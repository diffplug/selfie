// What a review page keeps between visits, for one folder: notes, accepted crosscuts, and the like. A browser keeps
// storage per origin, and each run of `selfie ui` is on a port of its own, so the local server keeps it for the page.
// A temporary file, since none of it is worth more than a restart of the machine. See docs/specs/ui.md -> Kept.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export interface Kept {
  read(): Promise<Readonly<Record<string, string>>>;
  /** Null forgets the key. */
  write(key: string, value: string | null): Promise<void>;
}

/** The file for this folder, which is a worktree's top folder, so parallel worktrees never share one. */
export function keptFile(root: string): string {
  const name = createHash("sha256").update(root).digest("hex").slice(0, 32);
  return path.join(tmpdir(), "selfie-kept", `${name}.json`);
}

export function keptIn(file: string): Kept {
  // One write at a time, so two can't each read the file and lose the other's key.
  let writing: Promise<unknown> = Promise.resolve();

  const read = async (): Promise<Record<string, string>> => {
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
        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        // Atomic, so a crash can't leave half of it for the next read.
        await writeFile(`${file}.tmp`, JSON.stringify(all), { mode: 0o600 });
        await rename(`${file}.tmp`, file);
      });
      writing = done.catch(() => undefined);
      return done;
    },
  };
}
