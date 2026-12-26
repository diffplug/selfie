// The SQL and render contracts against a SQLite-backed Durable Object, one for each test.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DurableObjectAdapter, type ProjectObjectLike, type SqlUsage } from "../../src/adapters/durable-object.ts";
import { imageInsertStatement, initStoreSchema, Sql, type SqlAdapter } from "../../src/core/index.ts";
import { describeBatchContract } from "../contract/render-batches-contract.ts";
import { describeMigrationContract } from "../contract/migration-contract.ts";
import { describeSqlContract } from "../contract/sql-contract.ts";
import { hashOf, insertedKey, withParamMode } from "../support/sql-params.ts";

const stubOf = (name: string) => env.PROJECTS.getByName(name) as unknown as ProjectObjectLike;
/** A new stub for each request. */
const connectTo = (name: string) => new DurableObjectAdapter(() => stubOf(name));
const fresh = () => crypto.randomUUID();
/** Nothing to clean up, since each test has an object of its own. */
const destroy = async () => {};

describeSqlContract("Durable Object in workerd", async () => {
  const name = fresh();
  return {
    connect: async () => connectTo(name),
    insertConcurrently: async (workloads, mode) => {
      let inFlight = 0;
      let peak = 0;
      const results = await Promise.all(
        workloads.map(async (hashes) => {
          const adapter = withParamMode(connectTo(name), mode);
          const counted: SqlAdapter = {
            execute: async (statements) => {
              peak = Math.max(peak, ++inFlight);
              try {
                return await adapter.execute(statements);
              } finally {
                inFlight--;
              }
            },
          };
          const sql = new Sql(counted);
          const keys: number[] = [];
          for (const hash of hashes) keys.push(insertedKey(await sql.run(imageInsertStatement(hash))));
          return keys;
        }),
      );
      expect(peak).toBeGreaterThan(1);
      return results;
    },
    destroy,
  };
});

describeBatchContract("Durable Object in workerd", "number", async () => {
  const name = fresh();
  return { connect: () => connectTo(name), destroy };
});

describeMigrationContract("Durable Object in workerd", async () => {
  const name = fresh();
  return { connect: async () => connectTo(name), destroy };
});

describe("a project's object", () => {
  it("enforces foreign keys without being asked", async () => {
    const sql = new Sql(connectTo(fresh()));
    await sql.batch([{ sql: "CREATE TABLE parents (id INTEGER PRIMARY KEY)" }, { sql: "CREATE TABLE children (parent INTEGER REFERENCES parents(id))" }]);
    await expect(sql.run({ sql: "INSERT INTO children VALUES (1)" })).rejects.toThrow(/FOREIGN KEY/);
  });

  it("undoes a whole request when one statement fails", async () => {
    const sql = new Sql(connectTo(fresh()));
    await sql.run({ sql: "CREATE TABLE t (n INTEGER)" });
    await expect(sql.batch([{ sql: "INSERT INTO t VALUES (1)" }, { sql: "INSERT INTO no_such_table VALUES (1)" }])).rejects.toThrow();
    expect(await sql.run({ sql: "SELECT * FROM t" })).toEqual([]);
  });

  it("holds nothing of another project's", async () => {
    const [one, other] = [new Sql(connectTo(fresh())), new Sql(connectTo(fresh()))];
    await initStoreSchema(one);
    expect(await other.run({ sql: "SELECT name FROM sqlite_master WHERE name = 'images'" })).toEqual([]);
  });

  it("says the rows each request read and wrote, and the database's size", async () => {
    const used: SqlUsage[] = [];
    const name = fresh();
    const sql = new Sql(new DurableObjectAdapter(() => stubOf(name), { used: (usage) => used.push(usage) }));
    await initStoreSchema(sql);
    used.length = 0;
    await sql.batch([imageInsertStatement(hashOf(1)), imageInsertStatement(hashOf(2))]);
    await sql.run({ sql: "SELECT key FROM images" });
    expect(used.map(({ rowsRead, rowsWritten }) => ({ rowsRead, rowsWritten }))).toEqual([{ rowsRead: expect.any(Number), rowsWritten: 2 }, { rowsRead: 2, rowsWritten: 0 }]);
    expect(used[1]!.databaseBytes).toBeGreaterThan(0);
  });
});

describe("a request lost on the way", () => {
  const lost = () => Object.assign(new Error("The object was restarted"), { retryable: true });
  const failing = (errors: Error[]) => {
    let asked = 0;
    const usage: SqlUsage = { rowsRead: 0, rowsWritten: 0, databaseBytes: 0 };
    const adapter = new DurableObjectAdapter(() => ({
      execute: async () => {
        const error = errors[asked++];
        if (error !== undefined) throw error;
        return { rows: [[]], usage };
      },
    }));
    return { sql: new Sql(adapter), asked: () => asked };
  };
  const read = { sql: "SELECT 1", idempotent: true };

  it("is sent again, once, if it's safe to run twice", async () => {
    const once = failing([lost()]);
    expect(await once.sql.run(read)).toEqual([]);
    expect(once.asked()).toBe(2);
    const twice = failing([lost(), lost()]);
    await expect(twice.sql.run(read)).rejects.toThrow("restarted");
    expect(twice.asked()).toBe(2);
  });

  it("is never sent again if any statement isn't, or the failure is the statement's own", async () => {
    const unsafe = failing([lost()]);
    await expect(unsafe.sql.batch([read, { sql: "INSERT INTO t VALUES (1)" }])).rejects.toThrow("restarted");
    expect(unsafe.asked()).toBe(1);
    const wrong = failing([new Error("no such table")]);
    await expect(wrong.sql.run(read)).rejects.toThrow("no such table");
    expect(wrong.asked()).toBe(1);
  });
});
