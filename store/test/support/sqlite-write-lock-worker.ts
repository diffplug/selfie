// Holds a database's write lock on its own thread for a while, for tests of a connection
// that meets it. Posts "locked" once it holds the lock, then the time it let go.
// Loaded by sqlite.test.ts, not by vitest.

import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

export interface WriteLockInput {
  readonly path: string;
  readonly holdMs: number;
}

const { path, holdMs } = workerData as WriteLockInput;
// With a busy timeout, as every connection openSqlite makes has: the connection under
// test holds a read lock for a moment on each try at switching to WAL, and a COMMIT
// that meets it without one fails at once with "database is locked".
const db = new DatabaseSync(path, { timeout: 30_000 });
db.exec("BEGIN IMMEDIATE");
parentPort!.postMessage("locked");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, holdMs);
const releasedAt = performance.timeOrigin + performance.now();
db.exec("COMMIT");
db.close();
parentPort!.postMessage(releasedAt);
