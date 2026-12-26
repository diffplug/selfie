// The SQL and render contracts inside workerd, against its local D1 binding, which is how
// the cloud reaches a project's database. Nothing here crosses to Node.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { D1BindingAdapter } from "selfie-store/adapters/d1-binding";
import { imageInsertStatement, initStoreSchema, RenderBatches, Sql, type SqlAdapter } from "../../src/core/index.ts";
import { describeBatchContract } from "../contract/render-batches-contract.ts";
import { describeMigrationContract } from "../contract/migration-contract.ts";
import { describeSqlContract } from "../contract/sql-contract.ts";
import { dropAllTables } from "../support/d1-harness.ts";
import { insertedKey, withParamMode } from "../support/sql-params.ts";

const connect = () => new D1BindingAdapter(env.DB);

/** Leaves the one database the binding has empty. */
const sweep = () => dropAllTables(new Sql(connect()));

describeSqlContract("D1 binding in workerd", async () => ({
  connect: async () => connect(),
  insertConcurrently: async (workloads, mode) => {
    let inFlight = 0;
    let peak = 0;
    const counted: SqlAdapter = {
      execute: async (statements) => {
        peak = Math.max(peak, ++inFlight);
        try {
          return await withParamMode(connect(), mode).execute(statements);
        } finally {
          inFlight--;
        }
      },
    };
    const results = await Promise.all(
      workloads.map(async (hashes) => {
        const sql = new Sql(counted);
        const keys: number[] = [];
        for (const hash of hashes) keys.push(insertedKey(await sql.run(imageInsertStatement(hash))));
        return keys;
      }),
    );
    // Fails the contract test: it proves nothing unless the workers really overlap.
    expect(peak).toBeGreaterThan(1);
    return results;
  },
  destroy: sweep,
}));

describeMigrationContract("D1 binding in workerd", async () => ({ connect: async () => connect(), destroy: sweep }));

describeBatchContract("D1 binding in workerd", "number", async () => ({ connect, destroy: sweep }));

it("reads past the first decision page through the binding, with and without a commit graph", async () => {
  const sql = new Sql(connect());
  try {
    await initStoreSchema(sql);
    const model = new RenderBatches({ sql });
    const gitSha = "a".repeat(40);
    const environment = "paged";
    const batch = await model.beginBatch({ environment, gitSha, scale: 1, viewport: { width: 100, height: 100 }, dirty: false });
    await model.recordRenders(batch.id, [{ story: "other", failure: "unavailable" }]);
    await model.finishBatch(batch.id, 1);
    // One bulk insert keeps the fixture independent of decision write chunk sizes.
    await sql.run({ sql: "INSERT INTO actors(name) VALUES ('reviewer')" });
    await sql.run({ sql: `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 5001)
      INSERT INTO stories(id) SELECT 'gone-' || i FROM n` });
    await sql.run({ sql: `INSERT INTO decisions(environment_key, commit_key, story_key, image_key, undone, decided_at, actor_key, batch_uuid)
      SELECT b.environment_key, b.commit_key, s.key, 0, 0, 123, a.key, b.id
      FROM render_batches b CROSS JOIN stories s CROSS JOIN actors a WHERE s.id LIKE 'gone-%'` });
    expect((await model.decisionsForSync(environment, [gitSha])).length).toBe(5_001);
    expect((await model.compareReached(batch.id)).renders.map(({ story }) => story)).toEqual(["other"]);
  } finally {
    await sweep();
  }
});

describe("the runtime these tests run in", () => {
  it("is workerd, with a real D1 binding", () => {
    expect(navigator.userAgent).toBe("Cloudflare-Workers");
    expect(env.DB.constructor.name).toBe("D1Database");
  });
});
