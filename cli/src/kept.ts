// What review pages keep between visits, for every project on this machine: one store for the person, as a browser
// keeps `localStorage` for an origin. Each run of `selfie ui` is on a port of its own, and a browser keeps storage by
// origin, so the local server keeps it for the page, in a database every server shares. See docs/specs/ui.md -> Kept.
import { closeSync, openSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { openSqlite } from "selfie-store/adapters/sqlite";
import { SelfieError } from "./errors.ts";

/** What a browser's `localStorage` takes: 5 MiB of keys and values, counted as JavaScript counts a string's length. */
const MAX_STORED_CHARACTERS = 5 * 1024 * 1024;

interface Kept {
  /** The store's version, and every key and value it holds, or null for those when it's at version `known`. */
  read(known?: number): Promise<{ readonly version: number; readonly values: Readonly<Record<string, string>> | null }>;
  /**
   * Sets the key to what `next` makes of its value, or forgets it on null, with no other write between. Refuses with
   * `storage-refused` a value that would take the store past its quota.
   */
  change(key: string, next: (now: string | null) => string | null): Promise<void>;
}

const versionOf = (db: DatabaseSync) => db.prepare("PRAGMA user_version").get()!.user_version as number;
const rowsOf = (db: DatabaseSync) => db.prepare("SELECT key, value FROM kept").all() as { key: string; value: string }[];
const valuesIn = (db: DatabaseSync) => Object.fromEntries(rowsOf(db).map(({ key, value }) => [key, value]));

export function keptIn(file: string): Kept {
  function open(): DatabaseSync {
    // Only this person's, since it holds what they wrote about private repositories. SQLite gives its `-wal` and `-shm`
    // files the database's mode.
    closeSync(openSync(file, "a", 0o600));
    const db = openSqlite(file);
    db.exec("CREATE TABLE IF NOT EXISTS kept (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT");
    return db;
  }

  return {
    async read(known) {
      using db = open();
      // So the values are the version's, not a write's since.
      db.exec("BEGIN");
      const version = versionOf(db);
      return { version, values: version === known ? null : valuesIn(db) };
    },

    async change(key, next) {
      using db = open();
      // Holds the write lock from the read to the commit. Closing `db` undoes a write that didn't reach the commit.
      db.exec("BEGIN IMMEDIATE");
      const now = (db.prepare("SELECT value FROM kept WHERE key = ?").get(key)?.value ?? null) as string | null;
      const value = next(now);
      if (value === now) return;
      if (value === null) db.prepare("DELETE FROM kept WHERE key = ?").run(key);
      else {
        db.prepare("INSERT OR REPLACE INTO kept VALUES (?, ?)").run(key, value);
        if (rowsOf(db).reduce((sum, row) => sum + row.key.length + row.value.length, 0) > MAX_STORED_CHARACTERS) {
          throw new SelfieError("storage-refused", `Pages of selfie ui keep at most ${MAX_STORED_CHARACTERS / 1024 / 1024} MiB on this machine, for every project, and that would pass it, so it wasn't kept. Deleting notes nobody needs makes room.`);
        }
      }
      db.exec(`PRAGMA user_version = ${versionOf(db) + 1}`);
      db.exec("COMMIT");
    },
  };
}
