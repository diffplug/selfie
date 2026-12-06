import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteAdapter } from "../src/adapters/sqlite.ts";
import { hashOf } from "./support/sql-params.ts";
import { createTempStore } from "./support/temp-store.ts";
import type { WriteLockInput } from "./support/sqlite-write-lock-worker.ts";
import { runInsertWorkers } from "./support/sqlite-workers.ts";

describe("SqliteAdapter across threads", () => {
  let temp: Awaited<ReturnType<typeof createTempStore>>;

  beforeEach(async () => {
    temp = await createTempStore();
  });

  afterEach(async () => {
    await temp.destroy();
  });

  // Guards the contract's concurrency tests: they prove nothing unless the
  // workers are really running at the same time.
  it("runs the workers' inserts at the same time", async () => {
    const images = Array.from({ length: 300 }, (_, i) => hashOf(i + 1, 500));
    const outputs = await runInsertWorkers(temp.path, [images, images, images, images], "number");
    const latestStart = Math.max(...outputs.map((output) => output.startedAt));
    const earliestFinish = Math.min(...outputs.map((output) => output.finishedAt));
    expect(latestStart).toBeLessThan(earliestFinish);
  });

  // As another process opening the same new database does, while it switches it to WAL.
  it("opens a new database while another connection holds its write lock", async () => {
    const path = join(dirname(temp.path), "new.db");
    const workerData: WriteLockInput = { path, holdMs: 500 };
    const worker = new Worker(new URL("./support/sqlite-write-lock-worker.ts", import.meta.url), { workerData });
    const message = () =>
      new Promise<unknown>((resolve, reject) => {
        worker.once("message", resolve);
        worker.once("error", reject);
      });
    await message();
    const released = message();
    const openedAt = performance.timeOrigin + performance.now();
    const adapter = new SqliteAdapter(path);
    expect(await adapter.execute([{ sql: "PRAGMA journal_mode" }])).toEqual([[{ journal_mode: "wal" }]]);
    adapter.close();
    // Proves nothing unless the open began while the lock was still held.
    expect(openedAt).toBeLessThan((await released) as number);
  });
});
