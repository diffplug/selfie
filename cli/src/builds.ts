// A render key says what pixels this output produces. Separately, remember which checkout
// last used this copy of the output so a checkout change can't silently relabel old pixels.
import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { mapConcurrently, type Sql } from "selfie-store";
import { SelfieError } from "./errors.ts";
import { headMovedAt, type Repo } from "./git.ts";

async function stamp(file: string) {
  try {
    const { mtimeNs, ctimeNs, ino, size } = await lstat(file, { bigint: true });
    return { modified: Number(mtimeNs / 1_000_000n), key: [mtimeNs, ctimeNs, ino, size].join("/") };
  } catch (error) {
    // Deleted paths are changes too.
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

interface Build {
  readonly dir: string;
  readonly hash: string | null;
  readonly gitSha: string;
  readonly dirty: readonly string[];
  /** Inspecting is read-only. Only a build command or explicit opt-in can confirm stale output. */
  readonly mode: "inspect" | "confirm" | "check";
}

export async function buildCheck(sql: Sql, repo: Repo) {
  await sql.run({ sql: "CREATE TABLE IF NOT EXISTS observed_builds (directory TEXT PRIMARY KEY, output TEXT NOT NULL, source TEXT NOT NULL) WITHOUT ROWID" });
  return async ({ dir, hash, gitSha, dirty, mode }: Build): Promise<boolean> => {
    if (hash === null) return true;
    const frame = await stamp(path.join(dir, "iframe.html"));
    if (frame === null) return true;
    // A successful external rebuild can write identical bytes, and still allow render reuse.
    const directory = await realpath(dir);
    const output = hash + "/" + frame.key;
    const changes = await mapConcurrently(dirty, 16, async (file) => [file, (await stamp(path.join(repo.root, file)))?.key]);
    const source = createHash("sha256").update(JSON.stringify([gitSha, changes])).digest("hex");
    const [prior] = await sql.run({ sql: "SELECT output, source FROM observed_builds WHERE directory = ?1", params: [directory], idempotent: true });
    if (prior?.output === output && prior.source === source) return true;
    if (mode !== "confirm") {
      const old = prior === undefined ? frame.modified < ((await headMovedAt(repo)) ?? 0) : prior.output === output;
      if (mode === "inspect") return !old;
      if (old) {
        throw new SelfieError("stale-build", "This built Storybook predates a checkout or source change. Rebuild it, use --build in a trusted checkout, or pass --no-build to confirm this output.");
      }
    }
    await sql.run({
      sql: "INSERT INTO observed_builds(directory, output, source) VALUES (?1, ?2, ?3) ON CONFLICT(directory) DO UPDATE SET output = excluded.output, source = excluded.source",
      params: [directory, output, source],
      idempotent: true,
    });
    return true;
  };
}
