// What a review page keeps between visits, for one folder: notes, accepted crosscuts, and the like. A browser keeps
// storage per origin, and each run of `selfie ui` is on a port of its own, so the local server keeps it for the page.
// A temporary file, since none of it is worth more than a restart of the machine. See docs/specs/ui.md -> Kept.
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { SelfieError } from "./errors.ts";

export interface Kept {
  read(): Promise<Readonly<Record<string, string>>>;
  /** Null forgets the key. */
  write(key: string, value: string | null): Promise<void>;
}

/**
 * Refuses a folder that isn't this user's alone, since `mkdir` takes one that's already there as it is, and in a shared
 * temporary folder someone else could make it first and put words in what gets pasted to an agent. Windows has no
 * owner to check, and keeps a temporary folder for each user.
 */
async function checkOurs(folder: string): Promise<void> {
  const user = process.getuid?.();
  if (user === undefined) return;
  const held = await lstat(folder);
  if (held.isDirectory() && !held.isSymbolicLink() && held.uid === user && (held.mode & 0o077) === 0) return;
  throw new SelfieError(
    "kept-not-ours",
    `Selfie keeps a page's notes in ${path.basename(folder)}, in the temporary folder, and someone else owns it or can change it, so nothing there is used. Remove it, and restart selfie ui.`,
  );
}

export function keptIn(file: string): Kept {
  const folder = path.dirname(file);
  // One write at a time, so two can't each read the file and lose the other's key.
  let writing: Promise<unknown> = Promise.resolve();

  const read = async (): Promise<Record<string, string>> => {
    try {
      await checkOurs(folder);
    } catch (failure) {
      // Not made yet, which is the same as nothing kept.
      if ((failure as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw failure;
    }
    try {
      const held: unknown = JSON.parse(await readFile(file, "utf8"));
      if (typeof held !== "object" || held === null || Array.isArray(held)) return {};
      return Object.fromEntries(Object.entries(held).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    } catch {
      // Not written yet, or cleared by the machine, which is the same as nothing kept.
      return {};
    }
  };

  return {
    read,
    write(key, value) {
      const done = writing.then(async () => {
        const all = await read();
        if (value === null) delete all[key];
        else all[key] = value;
        // Only this person's, since it holds what they wrote about a private repository.
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await checkOurs(folder);
        // Atomic, so a crash can't leave half of it for the next read, and named for this write alone, since another
        // `selfie ui` on the same folder may be writing too.
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify(all), { mode: 0o600 });
          await rename(temporary, file);
        } catch (failure) {
          await rm(temporary, { force: true });
          throw failure;
        }
      });
      writing = done.catch(() => undefined);
      return done;
    },
  };
}
