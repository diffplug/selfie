import { chunks, STATEMENTS_PER_REQUEST } from "./chunks.ts";
import { truncateHexHash } from "./image-hash.ts";
import type { Sql, SqlStatement } from "./sql.ts";

// As one bound parameter.
const HASHES_PER_STATEMENT = 1_000;

export type HashTable = "images" | "built_storybooks" | "built_storybook_files";

// The caller joins the row at the hash prefix as 'candidate'. Only an occupied prefix or zero
// can have a matching negative row. SQLite evaluates CASE lazily, so ordinary hits and misses
// each cost one primary-key probe.
export function resolvedHashKey(table: HashTable, hash: string, prefix: string): string {
  return `CASE WHEN candidate.hash = unhex(${hash}) THEN candidate.key
    WHEN candidate.key IS NOT NULL OR ${prefix} = 0 THEN
      (SELECT collision.key FROM ${table} collision WHERE collision.key < 0 AND collision.hash = unhex(${hash}))
    END`;
}

export function lookupHashKeyStatement(table: HashTable, hash: string) {
  return {
    sql: `SELECT ${resolvedHashKey(table, "?2", "CAST(?1 AS INTEGER)")} AS key
FROM (SELECT 1) LEFT JOIN ${table} candidate ON candidate.key = ?1`,
    params: [truncateHexHash(hash), hash],
    idempotent: true,
  } satisfies SqlStatement;
}

/** Choose and claim the key in one statement. A replay returns the same positive or negative key. */
export function insertHashKeyStatement(table: HashTable, hash: string): SqlStatement {
  const prefix = "CAST(?1 AS INTEGER)";
  return {
    sql: `INSERT INTO ${table}(key, hash) VALUES (
  CASE WHEN ${prefix} > 0 AND NOT EXISTS (
    SELECT 1 FROM ${table} WHERE key = ?1 AND hash <> unhex(?2)
  ) THEN ${prefix}
  ELSE COALESCE((SELECT key FROM ${table} WHERE key < 0 AND hash = unhex(?2)),
                (SELECT COALESCE(MIN(key), 0) - 1 FROM ${table} WHERE key < 0)) END, unhex(?2))
ON CONFLICT(key) DO UPDATE SET hash = excluded.hash
RETURNING key`,
    params: [truncateHexHash(hash), hash],
    idempotent: true,
  };
}

export function hashKeysStatement(table: HashTable, hashes: readonly string[], missingOnly = false): SqlStatement {
  const key = resolvedHashKey(table, "j.key", "j.value");
  return {
    sql: `SELECT j.key AS hash${missingOnly ? "" : `, ${key} AS key`}
FROM json_each(?1) j LEFT JOIN ${table} candidate ON candidate.key = j.value
${missingOnly ? `WHERE (${key}) IS NULL` : ""}`,
    params: [JSON.stringify(Object.fromEntries(hashes.map((hash) => [hash, truncateHexHash(hash)])))],
    idempotent: true,
  };
}

/** Which of these hashes a table has no row for, each once, in the order given. */
export async function missingHashes(sql: Sql, table: HashTable, hashes: readonly string[]): Promise<string[]> {
  const distinct = [...new Set(hashes)];
  const statements = chunks(distinct, HASHES_PER_STATEMENT).map((group) => hashKeysStatement(table, group, true));
  const missing = new Set<string>();
  for (const request of chunks(statements, STATEMENTS_PER_REQUEST)) {
    for (const rows of await sql.batch(request)) for (const row of rows) missing.add(row.hash as string);
  }
  return distinct.filter((hash) => missing.has(hash));
}
