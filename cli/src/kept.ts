// What a review page keeps between visits, for one folder: notes, accepted crosscuts, and the like. A browser keeps
// storage per origin, and each run of `selfie ui` is on a port of its own, so the local server keeps it for the page.
// A file beside the store, not in it, since nothing but the page reads it. See docs/specs/ui.md -> Kept.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** Far longer than a write takes, so a lock this old was left by a server that died holding it. */
const STALE_LOCK_MS = 10_000;

export interface Kept {
  read(): Promise<Readonly<Record<string, string>>>;
  /** Null forgets the key. */
  write(key: string, value: string | null): Promise<void>;
}

export function keptIn(file: string): Kept {
  const folder = path.dirname(file);
  // One write at a time, so two can't each read the file and lose the other's key. A lock on the disk, not in this
  // process, since every `selfie ui` on the same folder writes this file.
  const lock = `${file}.lock`;

  const read = async (): Promise<Record<string, string>> => {
    try {
      const held: unknown = JSON.parse(await readFile(file, "utf8"));
      if (typeof held !== "object" || held === null || Array.isArray(held)) return {};
      return Object.fromEntries(Object.entries(held).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    } catch {
      // Not written yet, or deleted, which is the same as nothing kept.
      return {};
    }
  };

  return {
    read,
    async write(key, value) {
      // Only this person's, since it holds what they wrote about a private repository.
      await mkdir(folder, { recursive: true, mode: 0o700 });
      for (;;) {
        try {
          await mkdir(lock);
          break;
        } catch (failure) {
          if ((failure as NodeJS.ErrnoException).code !== "EEXIST") throw failure;
          const since = await stat(lock).then((held) => Date.now() - held.mtimeMs, () => 0);
          if (since > STALE_LOCK_MS) await rm(lock, { recursive: true, force: true });
          else await sleep(5);
        }
      }
      try {
        const all = await read();
        if (value === null) delete all[key];
        else all[key] = value;
        // Atomic, so a crash can't leave half of it for the next read.
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify(all), { mode: 0o600 });
          await rename(temporary, file);
        } catch (failure) {
          await rm(temporary, { force: true });
          throw failure;
        }
      } finally {
        await rmdir(lock);
      }
    },
  };
}
