// Where local data lives, and the rules that keep untrusted names inside it.
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { isBatchId } from "selfie-store";
import { SelfieError } from "./errors.ts";
import type { Repo } from "./git.ts";

const READABLE_SLUG_CHARACTERS = 80;

const shortHash = (value: string, characters: number) =>
  createHash("sha256").update(value).digest("hex").slice(0, characters);

/**
 * The same text for every way of spelling one remote, with no credentials or port. An SSH and
 * an HTTPS clone of one repository share a store, and a token in the URL never reaches a path.
 */
export function normalizeOrigin(origin: string): string {
  const trimmed = origin.trim();
  let hostAndPath: string;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      hostAndPath = `${url.hostname}${url.pathname}`;
    } catch {
      // Unparseable, so drop everything that could be credentials.
      hostAndPath = trimmed.replace(/^[^/]*\/\//, "").replace(/^[^/]*@/, "");
    }
  } else {
    const scp = /^(?:[^@/:]+@)?([^/:]+):(.+)$/.exec(trimmed);
    hostAndPath = scp === null ? trimmed : `${scp[1]}/${scp[2]!.replace(/^\/+/, "")}`;
  }
  return hostAndPath
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
}

/**
 * A directory name for a project: readable, then a hash that keeps `a/b-c` and `a-b/c` apart.
 * It holds only `[a-z0-9-]`, so it holds no separator or dot: it can't climb out of Selfie's
 * home, and can't be a file there such as `d1.env`.
 */
export function projectSlug({ origin, commonDir }: Pick<Repo, "origin" | "commonDir">): string {
  if (origin === null) return `local-${shortHash(commonDir, 16)}`;
  const normalized = normalizeOrigin(origin);
  const readable = normalized
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, READABLE_SLUG_CHARACTERS)
    .replace(/^-+|-+$/g, "");
  return `${readable === "" ? "origin" : readable}-${shortHash(normalized, 8)}`;
}

/** Selfie's home. Holds every project's directory, what review pages keep, and `d1.env`, which nothing here reads. */
export function selfieHome(env: NodeJS.ProcessEnv): string {
  return path.resolve(env.SELFIE_HOME || path.join(homedir(), ".config", "selfie"));
}

/** Where a worktree's pages kept things before `localStorageFile`, which `selfie ui` moves into it (`docs/specs/ui.md` -> Kept). */
export const oldKeptFile = (directory: string, root: string): string => path.join(directory, "kept", `${shortHash(root, 32)}.json`);

/** What every review page on this machine keeps, for every project (`docs/specs/ui.md` -> Kept). */
export const localStorageFile = (home: string): string => path.join(home, "local-storage.db");

/** Refuses anything but a batch ID before it reaches a path. */
export function assertBatchId(batch: string): void {
  if (!isBatchId(batch)) throw new SelfieError("bad-batch-id", `"${batch}" isn't a batch ID. A review's JSON gives it as batchId.`);
}

/** `relative` under `root`, or null if it would land anywhere else. */
export function resolveInside(root: string, relative: string): string | null {
  const resolved = path.resolve(root, relative);
  return resolved.startsWith(`${path.resolve(root)}${path.sep}`) ? resolved : null;
}

/**
 * `relative` under `root`, reached through no existing symlink, or null if either boundary is crossed. A missing
 * component is allowed, for a configured output directory that has not been built yet.
 */
export async function resolveInsideWithoutSymlinks(root: string, relative: string): Promise<string | null> {
  const resolved = resolveInside(root, relative);
  if (resolved === null) return null;
  let at = path.resolve(root);
  for (const name of path.relative(at, resolved).split(path.sep)) {
    at = path.join(at, name);
    let stats: Stats;
    try {
      stats = await lstat(at);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return resolved;
      return null;
    }
    if (stats.isSymbolicLink()) return null;
  }
  return resolved;
}

/**
 * The manifest's path for a file, or why it can't be trusted. The manifest and the directory
 * are both within reach of the worker, so the file must lie under `root`, reached through no symlink, and be a
 * regular file.
 */
export async function regularFileInside(
  root: string,
  relative: string,
): Promise<{ file: string } | { refused: string }> {
  const file = resolveInside(root, relative);
  if (file === null) return { refused: `manifest path ${JSON.stringify(relative)} is outside the output directory` };
  // `lstat` follows a symlink in any directory above the last name, so each name below the root is checked in turn.
  let at = path.resolve(root);
  let stats: Stats | null = null;
  for (const name of path.relative(at, file).split(path.sep)) {
    if (stats?.isSymbolicLink()) return { refused: `manifest path ${JSON.stringify(relative)} passes through a symlink` };
    at = path.join(at, name);
    stats = await lstat(at).catch(() => null);
    if (stats === null) return { refused: `manifest path ${JSON.stringify(relative)} doesn't exist` };
  }
  if (!stats!.isFile()) return { refused: `manifest path ${JSON.stringify(relative)} isn't a regular file` };
  return { file };
}
