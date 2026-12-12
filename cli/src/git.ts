// Everything Selfie asks Git. Always argument arrays through `execFile`, never a shell.
import { isGitSha } from "selfie-store";
import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { SelfieError } from "./errors.ts";

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

// origin/HEAD is what a clone records. The rest are the usual names, for a repository whose
// remote was added by hand, or which has no remote at all.
const ORIGIN_HEAD = "refs/remotes/origin/HEAD";
const DEFAULT_BRANCH_CANDIDATES = [
  "refs/remotes/origin/main",
  "refs/remotes/origin/master",
  "refs/heads/main",
  "refs/heads/master",
];

interface GitResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function git(cwd: string, args: readonly string[]): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd, maxBuffer: MAX_OUTPUT_BYTES }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ code: 0, stdout, stderr });
      } else if (typeof error.code === "number") {
        resolve({ code: error.code, stdout, stderr });
      } else {
        reject(new SelfieError("git-failed", `Can't run git: ${error.message}`));
      }
    });
  });
}

/** Git's answer, trimmed, or null if it answered with a failure. */
async function ask(cwd: string, args: readonly string[]): Promise<string | null> {
  const { code, stdout } = await git(cwd, args);
  return code === 0 ? stdout.trim() : null;
}

export interface Repo {
  /** The working tree's top level. */
  readonly root: string;
  /** Shared by all of a repository's worktrees, so they share one store if there's no origin. */
  readonly commonDir: string;
  /** May hold credentials, so it goes no further than `projectSlug`. */
  readonly origin: string | null;
}

export async function openRepo(cwd: string): Promise<Repo> {
  const [root, commonDir] = (await ask(cwd, ["rev-parse", "--show-toplevel", "--git-common-dir"]))?.split("\n") ?? [];
  if (!root || !commonDir) {
    throw new SelfieError(
      "not-a-repository",
      `${cwd} isn't inside a Git working tree, and Selfie records every batch against a Git SHA.`,
    );
  }
  return {
    root,
    // Git may answer relative to `cwd`: `--path-format=absolute` would stop it, but needs Git 2.31.
    commonDir: await realpath(path.resolve(cwd, commonDir)),
    origin: await ask(root, ["remote", "get-url", "origin"]),
  };
}

/** HEAD's full SHA, or null if the repository has no commits yet. */
export const headSha = (repo: Repo): Promise<string | null> => resolveCommit(repo, "HEAD");

/** The branch HEAD is on, even with no commits yet, or null if it's detached. */
export const currentBranch = (repo: Repo): Promise<string | null> => ask(repo.root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);

/** When HEAD last moved here, by commit, checkout, or reset, in milliseconds. The commit's own time, if the reflog has none. */
export async function headMovedAt(repo: Repo): Promise<number | null> {
  const moved = /@\{(\d+)\}/.exec((await ask(repo.root, ["reflog", "-1", "--date=unix", "--format=%gd", "HEAD"])) ?? "")?.[1];
  const seconds = moved ?? (await ask(repo.root, ["show", "-s", "--format=%ct", "HEAD"]));
  return seconds === undefined || seconds === null ? null : Number(seconds) * 1000;
}

/** Modified, staged, and untracked paths across the whole working tree. Ignored files don't count. */
export async function dirtyPaths(repo: Repo): Promise<string[]> {
  // `-z` gives each path as it is, unquoted, and with no renames a rename is its two paths, each an entry of its own.
  const { code, stdout, stderr } = await git(repo.root, ["--no-optional-locks", "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"]);
  if (code !== 0) throw new SelfieError("git-failed", `git status failed: ${stderr.trim()}`);
  return stdout
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.slice(3));
}

/** Who `git config` says this is. */
export async function gitUserEmail(repo: Repo): Promise<string | null> {
  return (await ask(repo.root, ["config", "user.email"])) || null;
}

/** The commit a name means here, or null. Git answers `^<ref>` with a negated SHA, which names no commit. */
export async function resolveCommit(repo: Repo, ref: string): Promise<string | null> {
  if (ref.startsWith("-")) return null;
  const sha = await ask(repo.root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return sha !== null && isGitSha(sha) ? sha : null;
}

/** A missing starting commit is normal for a pulled batch. A broken walk from a known commit is not. */
async function history(repo: Repo, sha: string, options: readonly string[] = []): Promise<string | null> {
  const result = await git(repo.root, ["rev-list", ...options, sha]);
  if (result.code === 0) return result.stdout.trim();
  if ((await resolveCommit(repo, sha)) === null) return null;
  throw new SelfieError("git-failed", `Can't read the history of ${sha}: ${result.stderr.trim()}`);
}

/** Each commit this one reaches with what came right before it, for a server with no Git to ask. Nothing if this clone doesn't have it. */
export async function commitGraph(repo: Repo, sha: string): Promise<readonly { readonly sha: string; readonly parents: readonly string[] }[]> {
  const listed = await history(repo, sha, ["--parents"]);
  return listed === null ? [] : listed.split("\n").map((line) => {
    const [commit, ...parents] = line.split(" ");
    return { sha: commit!, parents };
  });
}

/** Every commit this one's history reaches, itself first, through every parent. Itself alone if this clone doesn't have it. */
export async function ancestorsOf(repo: Repo, sha: string): Promise<readonly string[]> {
  const listed = await history(repo, sha);
  return listed === null ? [sha] : listed.split("\n");
}

/** The default branch, by name, and where a commit left it. Each is null if Git can't say. */
export async function defaultBranchOf(repo: Repo, sha: string): Promise<{ readonly defaultBranch: string | null; readonly mergeBase: string | null }> {
  // One process however many names it tries, since this is asked often.
  const listed = await ask(repo.root, ["for-each-ref", "--format=%(objecttype) %(refname) %(symref)", ORIGIN_HEAD, ...DEFAULT_BRANCH_CANDIDATES]);
  const commits = new Map(
    (listed ?? "")
      .split("\n")
      .map((line) => line.split(" "))
      .filter(([type]) => type === "commit")
      .map(([, ref, target]) => [ref!, target ?? ""]),
  );
  const ref = commits.get(ORIGIN_HEAD) || (DEFAULT_BRANCH_CANDIDATES.find((candidate) => commits.has(candidate)) ?? null);
  return {
    // As a batch names the branch it was on, so `refs/remotes/origin/main` is `main`, which is what HEAD there is called.
    defaultBranch: ref?.replace(/^refs\/(?:remotes\/[^/]+|heads)\//, "") ?? null,
    mergeBase: ref === null ? null : await ask(repo.root, ["merge-base", sha, ref]),
  };
}

/**
 * When a branch's work began: the earliest author time of the commits it has that this base doesn't,
 * in milliseconds. A rebase keeps author times, so this holds still however often the base moves.
 * Null if there are no such commits.
 */
export async function earliestAuthoredSince(repo: Repo, base: string | null, sha: string): Promise<number | null> {
  const listed = await ask(repo.root, ["log", "--format=%at", base === null ? sha : `${base}..${sha}`]);
  if (listed === null || listed === "") return null;
  return listed.split("\n").reduce((earliest, at) => Math.min(earliest, Number(at)), Infinity) * 1000;
}
