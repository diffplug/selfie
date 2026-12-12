// The SQL and render contracts inside workerd, against its local D1 binding, which is how
// the cloud reaches a project's database. Nothing here crosses to Node.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { D1BindingAdapter } from "selfie-store/adapters/d1-binding";
import { imageInsertStatement, Sql, type SqlAdapter } from "../../src/core/index.ts";
import { describeBatchContract } from "../contract/render-batches-contract.ts";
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

describeBatchContract("D1 binding in workerd", "number", async () => ({ connect, destroy: sweep }));

describe("the runtime these tests run in", () => {
  it("is workerd, with a real D1 binding", () => {
    expect(navigator.userAgent).toBe("Cloudflare-Workers");
    expect(env.DB.constructor.name).toBe("D1Database");
  });
});
