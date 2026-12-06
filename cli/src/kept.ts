// What review pages keep between visits, for every project on this machine: one store for the person, as a browser
// keeps `localStorage` for an origin. Each run of `selfie ui` is on a port of its own, and a browser keeps storage by
// origin, so the local server keeps it for the page. Every server reads and writes the same files, by compare-and-swap,
// never a lock. See docs/specs/ui.md -> Kept.
import { randomUUID } from "node:crypto";
import { link, mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { SelfieError } from "./errors.ts";

/** What a browser's `localStorage` takes: 5 MiB of keys and values, counted as JavaScript counts a string's length. */
const MAX_STORED_CHARACTERS = 5 * 1024 * 1024;

/** Far longer than a write takes, so a temporary file this old was left by a server that died writing it. */
const STALE_TEMPORARY_MS = 10 * 60 * 1000;

const VERSION = /^(\d+)\.json$/;

interface Kept {
  /** The store's version, and every key and value it holds. */
  read(): Promise<{ readonly version: number; readonly values: Readonly<Record<string, string>> }>;
  /** The same, but null for what it holds when that's the version `known`. */
  readSince(known: number): Promise<{ readonly version: number; readonly values: Readonly<Record<string, string>> | null }>;
  /** Null forgets the key. Refuses with `storage-refused` a value that would take the store past its quota. */
  write(key: string, value: string | null): Promise<void>;
}

const versionFile = (directory: string, version: number) => path.join(directory, `${version}.json`);
const codeOf = (failure: unknown) => (failure as NodeJS.ErrnoException).code;

/** Every version's number, newest first. */
async function versions(directory: string): Promise<readonly number[]> {
  const names = await readdir(directory).catch((failure: unknown) => {
    if (codeOf(failure) === "ENOENT") return [];
    throw failure;
  });
  return names.flatMap((name) => VERSION.exec(name)?.[1] ?? []).map(Number).sort((a, b) => b - a);
}

/** A version's keys and values, or null if it isn't a JSON object of text. */
function parse(text: string): Map<string, string> | null {
  try {
    const held: unknown = JSON.parse(text);
    if (typeof held !== "object" || held === null || Array.isArray(held)) return null;
    const entries = Object.entries(held);
    return entries.every((entry): entry is [string, string] => typeof entry[1] === "string") ? new Map(entries) : null;
  } catch {
    return null;
  }
}

/** The highest version, and what the newest version that parses holds, or 0 and nothing with none. */
async function newest(directory: string): Promise<{ readonly version: number; readonly values: Map<string, string> }> {
  for (let gone = -1; ; ) {
    const listed = await versions(directory);
    const version = listed[0] ?? 0;
    try {
      for (const each of listed) {
        const values = parse(await readFile(versionFile(directory, each), "utf8"));
        if (values !== null) return { version, values };
      }
      return { version, values: new Map() };
    } catch (failure) {
      // A write removes a version only once two newer ones are there, so a file gone since it was listed means a newer
      // version to read. Windows refuses to open a file being deleted, with EPERM, rather than saying it's gone.
      const code = codeOf(failure);
      if ((code !== "ENOENT" && code !== "EPERM") || version <= gone) throw failure;
      gone = version;
    }
  }
}

const storedCharacters = (values: ReadonlyMap<string, string>) => [...values].reduce((sum, [key, value]) => sum + key.length + value.length, 0);

/**
 * Removes the versions before the one `written` replaced, and temporary files left by a server that died, as far as it
 * can: Windows refuses to delete a file another process has open, and a later write tries again.
 */
async function sweep(directory: string, written: number): Promise<void> {
  const names = await readdir(directory).catch(() => []);
  await Promise.allSettled(
    names.map(async (name) => {
      const file = path.join(directory, name);
      const version = VERSION.exec(name)?.[1];
      const stale = version !== undefined ? Number(version) < written - 1 : name.endsWith(".tmp") && Date.now() - (await stat(file)).mtimeMs > STALE_TEMPORARY_MS;
      if (stale) await rm(file, { force: true });
    }),
  );
}

export function keptIn(directory: string): Kept {
  /** The version this write made, or null if the change left the store as it was. */
  async function swap(key: string, value: string | null): Promise<number | null> {
    for (;;) {
      const { version, values } = await newest(directory);
      const before = values.get(key) ?? null;
      if (before === value) return null;
      if (value === null) values.delete(key);
      else values.set(key, value);
      if (value !== null && storedCharacters(values) > MAX_STORED_CHARACTERS) {
        throw new SelfieError("storage-refused", `Pages of selfie ui keep at most ${MAX_STORED_CHARACTERS / 1024 / 1024} MiB on this machine, for every project, and that would pass it, so it wasn't kept. Deleting notes nobody needs makes room.`);
      }
      // A new one each try, since a try that linked it shares its file with that version.
      const temporary = path.join(directory, `${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, JSON.stringify(Object.fromEntries(values)), { mode: 0o600 });
        // Fails if another write took the number first, and then the change is made again on what that one kept.
        await link(temporary, versionFile(directory, version + 1));
      } catch (failure) {
        if (codeOf(failure) !== "EEXIST") throw failure;
        continue;
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
      // A write that stalled between its read and its link can take a number a sweep freed after newer versions were
      // written, which no read will see. It's lost only if the newest still has the key as this write found it, since
      // this write's value, or another's of the key since, means it was seen, so a later write is never written over.
      if ((await versions(directory))[0] === version + 1 || ((await newest(directory)).values.get(key) ?? null) !== before) return version + 1;
    }
  }

  async function read() {
    const { version, values } = await newest(directory);
    return { version, values: Object.fromEntries(values) };
  }

  return {
    read,
    readSince: async (known) => (((await versions(directory))[0] ?? 0) === known ? { version: known, values: null } : read()),

    async write(key, value) {
      // Only this person's, since it holds what they wrote about private repositories.
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const written = await swap(key, value);
      if (written !== null) await sweep(directory, written);
    },
  };
}

/**
 * Moves what a worktree's pages kept before this store, in `file`, into the store, its notes under the key `notesKey`
 * gives, and deletes the file. A key the store already has stays as it is.
 */
export async function moveFolderFile(kept: Kept, file: string, notesKey: () => Promise<string>): Promise<void> {
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null) return;
  const [{ values }, notes] = await Promise.all([kept.read(), notesKey()]);
  for (const [key, value] of parse(text) ?? []) {
    const to = key === "selfie:notes:" ? notes : key;
    if (!Object.hasOwn(values, to)) await kept.write(to, value);
  }
  await rm(file, { force: true });
  await rm(`${file}.lock`, { recursive: true, force: true });
  await rmdir(path.dirname(file)).catch(() => undefined);
}
