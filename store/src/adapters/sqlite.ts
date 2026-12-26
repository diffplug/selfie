import { DatabaseSync } from "node:sqlite";
import type { SqlAdapter, SqlRow, SqlStatement } from "../core/index.ts";

// How long a connection waits on another connection's lock before failing.
const BUSY_TIMEOUT_MS = 30_000;

/**
 * A connection to the SQLite database at `path`, in WAL mode. Its statements block the calling thread, including on
 * another connection's lock: node:sqlite's `Database` class is synchronous too in Node 26. So connections on one
 * thread never overlap, and only separate threads or processes contend.
 */
export function openSqlite(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS });
  // SQLite fails the switch to WAL at once, whatever the timeout, while another
  // connection holds a write lock, as one opening the same new database does while it
  // makes the same switch. So this waits instead, until the other is done.
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return db;
    } catch (error) {
      // SQLITE_BUSY, in the low byte of the errcode, is another connection's lock.
      const locked = ((error as { errcode: number }).errcode & 0xff) === 5;
      if (!locked || Date.now() >= deadline) throw error;
      // Blocks the thread, as a statement waiting on a lock does.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

/** Local SQL through node:sqlite. One instance is one connection; open several on the same file for several connections. */
export class SqliteAdapter implements SqlAdapter {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    this.#db = openSqlite(path);
    // Most commits need no fsync. A power cut can lose recent rows, which only
    // orphans their bytes, and can't corrupt the database.
    this.#db.exec("PRAGMA synchronous = NORMAL");
    // SQLite leaves foreign keys off by default, and D1 always enforces them, so this is as D1 does.
    this.#db.exec("PRAGMA foreign_keys = ON");
  }

  async execute(statements: readonly SqlStatement[]): Promise<SqlRow[][]> {
    return this.#run(statements);
  }

  #run(statements: readonly SqlStatement[]): SqlRow[][] {
    return statements.map(({ sql, params = [] }) => {
      const rows = this.#db.prepare(sql).all(...params);
      return rows.map((row) => ({ ...row }) as SqlRow);
    });
  }

  async transact(statements: readonly SqlStatement[]): Promise<SqlRow[][]> {
    // Takes the write lock at once, waiting for it, since one taken after a read fails if another connection wrote between.
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.#run(statements);
      this.#db.exec("COMMIT");
      return rows;
    } catch (error) {
      // Some failures, such as a full disk, have already rolled it back.
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.#db.close();
  }
}
