import type { SqlAdapter, SqlRow } from "../../src/core/index.ts";

/**
 * The D1 REST API documents its parameters as strings, so SQL tests run with
 * numbers bound as numbers and again with them converted to strings.
 */
export type ParamMode = "number" | "string";

/** A valid SHA-256 with a chosen 53-bit prefix and a distinct suffix. */
export function hashOf(n: number, prefix = n): string {
  return ((BigInt(prefix) << 203n) | BigInt(n)).toString(16).padStart(64, "0");
}

/** A decision's target, for tests that don't care which batch and commit it names. */
export const ON = { batchId: "00000000-0000-4000-8000-000000000001", gitSha: "e".repeat(40) };

/** The key from an image insert's rows. Throws rather than asserts, since worker threads use this too. */
export function insertedKey(rows: readonly SqlRow[]): number {
  const key = rows[0]?.key;
  if (rows.length !== 1 || typeof key !== "number") {
    throw new TypeError(`Expected one row with a numeric key, got ${JSON.stringify(rows)}`);
  }
  return key;
}

export function withParamMode(adapter: SqlAdapter, mode: ParamMode): SqlAdapter {
  if (mode === "number") return adapter;
  return {
    execute: (statements) =>
      adapter.execute(
        statements.map(({ params = [], ...rest }) => ({ ...rest, params: params.map(String) })),
      ),
  };
}
