import { DatabaseSync } from "node:sqlite";
import { initStoreSchema, Sql, STORE_SCHEMA_VERSION, type SqlRow, type SqlStatement } from "selfie-store";
import { describe, expect, it } from "vitest";
import { rewind, type RewindableObject } from "../src/worker/rewind.ts";

const NO_WAIT = async () => undefined;
const NO_FAULT = (error: unknown): string => {
  throw error;
};

/** An object as Cloudflare runs one: a restart fails the request that asks for it, and is when a rewind happens. */
function fakeObject() {
  const open = () => new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  const bookmarks: Uint8Array[] = [];
  let db = open();
  let run = 0;
  let next: string | null = null;
  /** How many requests to restart are lost on the way, and whether it restarts by itself just before it's told to rewind. */
  const faults = { lost: 0, restartsFirst: false };
  /** What its database is now, by a name. */
  const mark = () => `mark-${bookmarks.push(db.serialize()) - 1}`;
  const execute = (statements: readonly SqlStatement[]) => statements.map(({ sql, params = [] }) => db.prepare(sql).all(...params).map((row) => ({ ...row }) as SqlRow));
  const object: RewindableObject = {
    execute: async (statements) => ({ rows: execute(statements), usage: { rowsRead: 0, rowsWritten: 0, databaseBytes: 0 } }),
    run: async () => String(run),
    rewindWhenRestarted: async (to) => {
      if (faults.restartsFirst) run++;
      next = String(to);
      return { undo: mark(), run: String(run) };
    },
    restart: async () => {
      if (faults.lost-- > 0) throw new Error("Network connection lost.");
      if (next !== null) {
        db = open();
        db.deserialize(bookmarks[Number(next.slice("mark-".length))]!);
        next = null;
      }
      run++;
      throw new Error("Restarted to rewind its database");
    },
  };
  const sql = new Sql({ execute: async (statements) => execute(statements) });
  const decide = (story: number) => sql.run({ sql: "INSERT INTO decisions VALUES (1, 1, ?, 1, 0, 1, 1, zeroblob(16))", params: [story] });
  return { object, mark, faults, sql, decide };
}

describe("rewinding a project", () => {
  it("takes its database back, says what it held, and can be undone", async () => {
    const { object, mark, sql, decide } = fakeObject();
    await initStoreSchema(sql);
    await decide(1);
    const then = mark();
    await decide(2);
    const told: string[] = [];
    const rewound = await rewind(() => object, then, (undo) => told.push(undo), NO_FAULT, NO_WAIT);
    expect(rewound).toMatchObject({ before: { decisions: 2 }, after: { batches: 0, renders: 0, decisions: 1 }, problem: null });
    expect(told).toEqual([rewound.undo]);
    expect(await rewind(() => object, rewound.undo, () => undefined, NO_FAULT, NO_WAIT)).toMatchObject({ before: { decisions: 1 }, after: { decisions: 2 }, problem: null });
  });

  it("leaves it at this release's schema, though it had none then, since running Workers won't look again", async () => {
    const { object, mark, sql } = fakeObject();
    const empty = mark();
    await initStoreSchema(sql);
    expect(await rewind(() => object, empty, () => undefined, NO_FAULT, NO_WAIT)).toMatchObject({ after: { decisions: 0 }, problem: null });
    expect(await sql.run({ sql: "SELECT version FROM schema_version" })).toEqual([{ version: STORE_SCHEMA_VERSION }]);
  });

  it("works on a database that can't be read", async () => {
    const { object, mark, sql, decide } = fakeObject();
    await initStoreSchema(sql);
    await decide(1);
    const then = mark();
    await sql.run({ sql: "DROP TABLE decisions" });
    expect(await rewind(() => object, then, () => undefined, NO_FAULT, NO_WAIT)).toMatchObject({ before: null, after: { decisions: 1 }, problem: null });
  });

  it("asks again for a restart that was lost, and never says it's rewound when it hasn't restarted", async () => {
    const { object, mark, faults, sql, decide } = fakeObject();
    await initStoreSchema(sql);
    const then = mark();
    await decide(1);
    faults.lost = 2;
    expect(await rewind(() => object, then, () => undefined, NO_FAULT, NO_WAIT)).toMatchObject({ after: { decisions: 0 }, problem: null });
    await decide(1);
    faults.lost = 1;
    faults.restartsFirst = true;
    expect(await rewind(() => object, then, () => undefined, NO_FAULT, NO_WAIT)).toMatchObject({ after: { decisions: 0 }, problem: null });
    faults.lost = 100;
    const stuck = await rewind(() => object, then, () => undefined, () => "7K3MQ9XP", NO_WAIT);
    expect(stuck).toMatchObject({ after: null, problem: "It didn't restart, and rewinds whenever it next does. Error code: 7K3MQ9XP" });
    expect(stuck.undo).not.toBe("");
  });

  it("answers in its own words when the database can't be brought up to date, and tells the error only to the log", async () => {
    const { object, mark, sql } = fakeObject();
    await sql.run({ sql: "CREATE TABLE schema_version (version INTEGER)" });
    await sql.run({ sql: "INSERT INTO schema_version VALUES (999999)" });
    const then = mark();
    const failures: unknown[] = [];
    const failed = (error: unknown) => {
      failures.push(error);
      return "7K3MQ9XP";
    };
    const { after, problem } = await rewind(() => object, then, () => undefined, failed, NO_WAIT);
    expect(after).toBeNull();
    expect(problem).toBe("It restarted, but its database couldn't be brought to this release's schema and read. Error code: 7K3MQ9XP");
    expect(failures).toEqual([expect.any(Error)]);
  });
});
