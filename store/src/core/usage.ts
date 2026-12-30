// How much a project has recorded and stored, counted in its own database, in the same request as what it counts. Only a
// store that's given one counts, which is a registered project's. See docs/specs/cloud.md -> Limits.
import { lookupHashKeyStatement, type HashTable } from "./hash-keys.ts";
import type { Sql, SqlStatement } from "./sql.ts";
import { uuidBytes } from "./sql-bytes.ts";

export const CREATE_USAGE_TABLE = `CREATE TABLE IF NOT EXISTS usage (
  month TEXT PRIMARY KEY,
  renders INTEGER NOT NULL DEFAULT 0,
  files INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0
) STRICT, WITHOUT ROWID`;

const ADD_FILE = "ON CONFLICT(month) DO UPDATE SET files = files + excluded.files, bytes = bytes + excluded.bytes";

export interface Used {
  /** Recorded this month. */
  readonly renders: number;
  /** New ones stored this month, whatever kind they are. */
  readonly files: number;
  /** Everything stored, in any month. */
  readonly bytes: number;
}

/**
 * Needs an adapter that runs a request as one transaction, as a Durable Object's does. Each statement goes in the same
 * one as what it counts, which can then run again and count nothing twice.
 */
export class Usage {
  readonly #sql: Sql;
  readonly #now: () => number;

  constructor({ sql, now = Date.now }: { readonly sql: Sql; readonly now?: () => number }) {
    this.#sql = sql;
    this.#now = now;
  }

  async read(): Promise<Used> {
    const [row] = await this.#sql.run({
      sql: `SELECT COALESCE(SUM(renders) FILTER (WHERE month = ?1), 0) AS renders,
  COALESCE(SUM(files) FILTER (WHERE month = ?1), 0) AS files, COALESCE(SUM(bytes), 0) AS bytes FROM usage`,
      params: [this.#month()],
      idempotent: true,
    });
    return row as unknown as Used;
  }

  /** Counts a file, unless its table has a row for it already. Goes before the statement that adds the row. */
  fileStatement(table: HashTable, hash: string, bytes: number): SqlStatement {
    const lookup = lookupHashKeyStatement(table, hash);
    return {
      sql: `INSERT INTO usage(month, files, bytes) SELECT ?3, 1, CAST(?4 AS INTEGER) FROM (${lookup.sql}) found WHERE found.key IS NULL ${ADD_FILE}`,
      params: [...lookup.params, this.#month(), bytes],
      idempotent: true,
    };
  }

  /**
   * These statements, which record a batch's renders of these stories, between two that count those it didn't hold: all
   * it holds of them after, less all it held before. Only of them, so a batch sent in many requests isn't read again by each.
   */
  countingRenders(batchId: string, stories: Iterable<string>, recording: readonly SqlStatement[]): SqlStatement[] {
    const names = JSON.stringify([...stories]);
    // One month for both, even at midnight.
    const month = this.#month();
    const add = (sign: "-" | ""): SqlStatement => ({
      sql: `INSERT INTO usage(month, renders) SELECT ?1, ${sign}COUNT(*)
FROM render_batches b CROSS JOIN json_each(?3) j CROSS JOIN stories s ON s.id = j.value CROSS JOIN renders r ON r.batch_key = b.key AND r.story_key = s.key
WHERE b.id = ${uuidBytes("?2")}
ON CONFLICT(month) DO UPDATE SET renders = renders + excluded.renders`,
      params: [month, batchId, names],
      idempotent: true,
    });
    return [add("-"), ...recording, add("")];
  }

  /** Counts a file that no table has a row for. Counts it again if it's asked again. */
  async addFile(bytes: number): Promise<void> {
    await this.#sql.run({ sql: `INSERT INTO usage(month, files, bytes) VALUES (?1, 1, CAST(?2 AS INTEGER)) ${ADD_FILE}`, params: [this.#month(), bytes] });
  }

  /** In UTC, as "2026-12". */
  #month(): string {
    return new Date(this.#now()).toISOString().slice(0, 7);
  }
}
