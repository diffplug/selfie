import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { imageInsertStatement, initStoreSchema, RenderBatches, Sql, STORE_SCHEMA_VERSION, type StoreMigration, type StoreSchema } from "../../src/core/index.ts";
import { STORE_TABLES } from "../../src/core/store.ts";
import { hashOf } from "../support/sql-params.ts";
import type { SqlTestDatabase } from "./sql-contract.ts";

const V = STORE_SCHEMA_VERSION;
const SHA = "a".repeat(40);
const ENV = "env";

/** Adds a column, which code from before it never looks at. */
const addNote: StoreMigration = { from: V, usableBy: V, statements: [{ sql: "ALTER TABLE stories ADD COLUMN note TEXT" }, { sql: "UPDATE stories SET note = 'was ' || id" }] };
/** Makes a table again that others refer to, as changing a column's type takes, which code from before can't use. */
const remakeActors: StoreMigration = {
  from: V + 1,
  usableBy: V + 2,
  statements: [
    { sql: "PRAGMA defer_foreign_keys = on" },
    { sql: "CREATE TABLE actors_kept AS SELECT * FROM actors" },
    { sql: "DROP TABLE actors" },
    { sql: "CREATE TABLE actors (key INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL) STRICT" },
    // Under its own name, since that's what settles the foreign keys that dropping it broke. Renaming a copy doesn't.
    { sql: "INSERT INTO actors SELECT key, name, 'person' FROM actors_kept" },
    { sql: "DROP TABLE actors_kept" },
  ],
};
const at = (version: number, migrations: readonly StoreMigration[]): StoreSchema => ({ version, migrations, tables: ["CREATE TABLE IF NOT EXISTS added_after (n INTEGER)"] });
const ONE_ON = at(V + 1, [addNote]);
const TWO_ON = at(V + 2, [addNote, remakeActors]);

/** Run this with a factory to prove an adapter can migrate a store. */
export function describeMigrationContract(name: string, factory: () => Promise<Pick<SqlTestDatabase, "connect" | "destroy">>): void {
  describe(`migration contract: ${name}`, () => {
    let database: Awaited<ReturnType<typeof factory>>;
    let sql: Sql;
    const connect = async () => new Sql(await database.connect());
    const versionOf = async () => (await sql.run({ sql: "SELECT version, usable_by FROM schema_version" }))[0];
    const columnsOf = async (table: string) => (await sql.run({ sql: `SELECT name FROM pragma_table_info('${table}')` })).map((row) => row.name);
    /** Everything the store's own tables hold, but for what these migrations add. */
    const contents = async () =>
      Object.fromEntries(await Promise.all(STORE_TABLES.map(async (table) => {
        const columns = (await columnsOf(table)).filter((column) => column !== "note" && column !== "kind");
        return [table, await sql.run({ sql: `SELECT ${columns.map((column) => (table === "images" || /id|sha_bytes|uuid|reused/.test(String(column)) ? `hex(${column}) AS ${column}` : column)).join(", ")} FROM ${table} ORDER BY 1, 2` })];
      })));

    beforeEach(async () => {
      database = await factory();
      sql = await connect();
      await initStoreSchema(sql);
      const model = new RenderBatches({ sql });
      await sql.run(imageInsertStatement(hashOf(1)));
      const batch = await model.beginBatch({ environment: ENV, gitSha: SHA, scale: 1, viewport: { width: 100, height: 100 }, dirty: false });
      await model.recordRenders(batch.id, [{ story: "one", imageHash: hashOf(1) }, { story: "two", failure: "broke" }]);
      await model.finishBatch(batch.id, 2);
      await sql.batch([
        { sql: "INSERT INTO actors(name) VALUES ('reviewer')" },
        { sql: `INSERT INTO decisions(environment_key, commit_key, story_key, image_key, undone, decided_at, actor_key, batch_uuid)
          SELECT b.environment_key, b.commit_key, r.story_key, r.image_key, 0, 123, a.key, b.id
          FROM render_batches b JOIN renders r ON r.batch_key = b.key CROSS JOIN actors a WHERE r.image_key IS NOT NULL` },
      ]);
    });

    afterEach(() => database.destroy());

    it("runs every migration a store lacks, in order, and keeps what it holds", async () => {
      const before = await contents();
      expect(before.decisions).toHaveLength(1);
      await initStoreSchema(sql, TWO_ON);
      expect(await versionOf()).toEqual({ version: V + 2, usable_by: V + 2 });
      expect(await contents()).toEqual(before);
      expect(await sql.run({ sql: "SELECT id, note FROM stories ORDER BY id" })).toEqual([{ id: "one", note: "was one" }, { id: "two", note: "was two" }]);
      expect(await columnsOf("actors")).toEqual(["key", "name", "kind"]);
      expect(await sql.run({ sql: "PRAGMA foreign_key_check" })).toEqual([]);
      // What refers to the table made again still does.
      await expect(sql.run({ sql: "DELETE FROM actors" })).rejects.toThrow();
    });

    it("migrates a store from before the version said which code can use it", async () => {
      await sql.run({ sql: "ALTER TABLE schema_version DROP COLUMN usable_by" });
      await initStoreSchema(sql);
      await initStoreSchema(sql, ONE_ON);
      expect(await versionOf()).toEqual({ version: V + 1, usable_by: V });
    });

    it("leaves a store as it was if any statement of a migration fails", async () => {
      const before = await contents();
      const breaks = at(V + 1, [{ ...addNote, statements: [...addNote.statements, { sql: "INSERT INTO no_such_table VALUES (1)" }] }]);
      await expect(initStoreSchema(sql, breaks)).rejects.toThrow(/no_such_table/);
      expect(await versionOf()).toEqual({ version: V, usable_by: null });
      expect(await columnsOf("stories")).toEqual(["key", "id"]);
      expect(await contents()).toEqual(before);
      // And the connection is still good.
      await initStoreSchema(sql, ONE_ON);
      expect((await versionOf())?.version).toBe(V + 1);
    });

    it("migrates once when several connections start together", async () => {
      const connections = await Promise.all(Array.from({ length: 4 }, connect));
      await Promise.all(connections.map((connection) => initStoreSchema(connection, TWO_ON)));
      expect((await versionOf())?.version).toBe(V + 2);
      expect(await columnsOf("stories")).toEqual(["key", "id", "note"]);
    });

    it("runs nothing of a migration another connection has already run", async () => {
      // One that read the version, then was slower to start.
      let raced = false;
      const adapter = await database.connect();
      const slow = new Sql({
        execute: (statements) => adapter.execute(statements),
        transact: async (statements) => {
          if (!raced) {
            raced = true;
            await initStoreSchema(await connect(), ONE_ON);
          }
          return adapter.transact!(statements);
        },
      });
      await initStoreSchema(slow, ONE_ON);
      expect(raced).toBe(true);
      expect((await versionOf())?.version).toBe(V + 1);
    });

    it("opens a newer store that says this code can use it, adding nothing, and refuses one that doesn't", async () => {
      await initStoreSchema(sql, ONE_ON);
      const older: StoreSchema = { version: V, migrations: [], tables: ["CREATE TABLE never_made (n INTEGER)"] };
      await initStoreSchema(sql, older);
      expect(await columnsOf("never_made")).toEqual([]);
      expect(await new RenderBatches({ sql }).batchesAt(SHA, ENV)).toHaveLength(1);
      await initStoreSchema(sql, TWO_ON);
      await expect(initStoreSchema(sql, older)).rejects.toMatchObject({ name: "StoreSchemaError", found: V + 2, newer: true });
    });

    it("refuses a store no migration starts from, and changes nothing", async () => {
      const gap = at(V + 2, [remakeActors]);
      await expect(initStoreSchema(sql, gap)).rejects.toMatchObject({ name: "StoreSchemaError", found: V });
      expect(await versionOf()).toEqual({ version: V, usable_by: null });
    });
  });
}
