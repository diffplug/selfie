// One project's local data: `<home>/<slug>/`, which holds its store, the per-batch directories
// reviews write, and the scratch directories renders use. Every fact about a batch is in the
// store: a batch directory is only a disposable cache of what was exported for it.
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { FilesystemBlobStorage } from "selfie-store/adapters/filesystem-blob";
import { sharpCodec } from "selfie-store/adapters/sharp-codec";
import { SqliteAdapter } from "selfie-store/adapters/sqlite";
import { Blobs, initStoreSchema, isBatchId, RenderBatches, Sql, Store, BuiltStorybooks, DerivedBlobs, type ApprovedSince, type SinceBase, type CompareOptions, type Comparison, type RenderBatch } from "selfie-store";
import { buildCheck } from "./builds.ts";
import { SelfieError } from "./errors.ts";
import { ancestorsOf, defaultBranchOf, earliestAuthoredSince, headSha, openRepo, type Repo } from "./git.ts";
import { assertBatchId, projectSlug, selfieHome } from "./paths.ts";

/** How many batches keep their exported images. Older ones are deleted by the next review. */
const BATCH_DIRECTORIES_KEPT = 20;
/** A render directory this old belongs to a process that crashed, and a `selfie flakes` run's to one nobody is reading. */
const STALE_MS = 24 * 60 * 60 * 1000;

/**
 * The newest real render of each built Storybook this machine can reuse. Local only: it's in the project's
 * `store.db`, and not in the store's schema, which D1 also has.
 */
export interface RenderKeys {
  /** The batch remembered for a render identity, or null. */
  readonly find: (identity: string) => Promise<string | null>;
  /** Remembers a batch for it, or with null forgets what was. */
  readonly remember: (identity: string, batchId: string | null) => Promise<void>;
}

function renderKeysIn(sql: Sql): RenderKeys {
  return {
    async find(identity) {
      const [row] = await sql.run({
        sql: "SELECT batch_id FROM render_keys WHERE key = ?1",
        params: [identity],
        idempotent: true,
      });
      return (row?.batch_id as string | undefined) ?? null;
    },
    async remember(identity, batchId) {
      await sql.run(
        batchId === null
          ? { sql: "DELETE FROM render_keys WHERE key = ?1", params: [identity], idempotent: true }
          : {
              sql: `INSERT INTO render_keys(key, batch_id) VALUES (?1, ?2)
ON CONFLICT(key) DO UPDATE SET batch_id = excluded.batch_id`,
              params: [identity, batchId],
              idempotent: true,
            },
      );
    },
  };
}

export interface Project {
  readonly repo: Repo;
  /** `<home>`, Selfie's home. */
  readonly home: string;
  /** `<home>/<slug>` */
  readonly directory: string;
  readonly renderKeys: RenderKeys;
  /** The image pairs last shown by a CLI review of each batch against approvals. */
  readonly reviews: {
    find(batchId: string): Promise<string | null>;
    remember(batchId: string, pairs: string): Promise<void>;
  };
  readonly store: Store;
  readonly storybooks: BuiltStorybooks;
  readonly derived: DerivedBlobs;
  readonly batches: RenderBatches;
  readonly checkBuild: Awaited<ReturnType<typeof buildCheck>>;
  readonly close: () => void;
}

/** Opens the store of the repository at `cwd`, creating it if this is the first command there. */
export async function openProject({ cwd, env }: { cwd: string; env: NodeJS.ProcessEnv }): Promise<Project> {
  const repo = await openRepo(cwd);
  const home = selfieHome(env);
  const directory = path.join(home, projectSlug(repo));
  // Screenshots of a private repository are nobody else's business on a shared machine.
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const adapter = new SqliteAdapter(path.join(directory, "store.db"));
  const sql = new Sql(adapter);
  await initStoreSchema(sql);
  await sql.run({ sql: "CREATE TABLE IF NOT EXISTS render_keys (key TEXT PRIMARY KEY, batch_id TEXT NOT NULL) WITHOUT ROWID" });
  await sql.run({ sql: "CREATE TABLE IF NOT EXISTS reviewed_pairs (batch_id TEXT PRIMARY KEY, digest TEXT NOT NULL) WITHOUT ROWID" });
  const blob = new Blobs(new FilesystemBlobStorage(path.join(directory, "blobs")));
  return {
    repo,
    home,
    directory,
    renderKeys: renderKeysIn(sql),
    reviews: {
      async find(batchId) {
        const [row] = await sql.run({ sql: "SELECT digest FROM reviewed_pairs WHERE batch_id = ?1", params: [batchId], idempotent: true });
        return (row?.digest as string | undefined) ?? null;
      },
      async remember(batchId, pairs) {
        await sql.run({
          sql: "INSERT INTO reviewed_pairs(batch_id, digest) VALUES (?1, ?2) ON CONFLICT(batch_id) DO UPDATE SET digest = excluded.digest",
          params: [batchId, pairs],
          idempotent: true,
        });
      },
    },
    store: new Store({ sql, blob, codec: sharpCodec }),
    storybooks: new BuiltStorybooks({ sql, blob }),
    derived: new DerivedBlobs(blob),
    batches: new RenderBatches({ sql }),
    checkBuild: await buildCheck(sql, repo),
    close: () => adapter.close(),
  };
}

/** HEAD, and the batches there in an environment, newest first. */
export async function batchesAtHead(project: Project, environment: string): Promise<{ readonly head: string | null; readonly batches: readonly RenderBatch[] }> {
  const head = await headSha(project.repo);
  return { head, batches: head === null ? [] : await project.batches.batchesAt(head, environment) };
}

/**
 * The commits whose approvals count for a batch: its history, and on a branch every commit its
 * earlier batches were recorded at since its own work began, which a rebase may have left out of
 * that history. See `docs/specs/renders.md` -> Approvals.
 */
export async function reachableCommits(project: Project, { gitSha, branch, environment, startedAt }: Pick<RenderBatch, "gitSha" | "branch" | "environment" | "startedAt">): Promise<readonly string[]> {
  const ancestors = await ancestorsOf(project.repo, gitSha);
  if (branch === null) return ancestors;
  const { defaultBranch, mergeBase } = await defaultBranchOf(project.repo, gitSha);
  // With no default branch, there's no telling where a branch's own work began.
  if (defaultBranch === null || branch === defaultBranch) return ancestors;
  const began = await earliestAuthoredSince(project.repo, mergeBase, gitSha);
  if (began === null) return ancestors;
  return [...new Set([...ancestors, ...(await project.batches.commitsOfBranch(branch, environment, began, startedAt))])];
}

/** A batch compared with what history has approved, which is what deciding on it and looking at it both use. */
export async function compareAsReviewed(project: Project, batchId: string, options?: CompareOptions): Promise<Comparison> {
  const batch = await requireBatch(project, batchId);
  const decisions = await project.batches.decisionsAt(batch.environment, await reachableCommits(project, batch));
  return project.batches.compareFromHistory(batchId, decisions, options);
}

/** See `docs/specs/renders.md` -> Approved since a base. With no default branch to tell one from, there's no saying. */
export async function approvedSinceOf(project: Project, batchId: string): Promise<ApprovedSince> {
  const batch = await requireBatch(project, batchId);
  const { batches, repo } = project;
  const { defaultBranch } = await defaultBranchOf(repo, batch.gitSha);
  if (defaultBranch === null) return { base: null, renders: [] };
  const commits = await reachableCommits(project, batch);
  const base = await batches.baseAmong(defaultBranch, batch, commits);
  const [decisions, baseDecisions] = await Promise.all([batches.decisionsAt(batch.environment, commits), base === null ? [] : batches.decisionsAt(base.environment, await ancestorsOf(repo, base.gitSha))]);
  return { base, renders: await batches.approvedSinceFromHistory(batchId, decisions, baseDecisions) };
}

/** See `docs/specs/renders.md` -> Changed since a base, with the base `approvedSinceOf` finds. */
export async function sinceBaseOf(project: Project, batchId: string): Promise<SinceBase> {
  const batch = await requireBatch(project, batchId);
  const { batches, repo } = project;
  const { defaultBranch } = await defaultBranchOf(repo, batch.gitSha);
  if (defaultBranch === null) return { base: null, renders: [] };
  const commits = await reachableCommits(project, batch);
  const base = await batches.baseAmong(defaultBranch, batch, commits);
  if (base === null) return { base, renders: [] };
  return { base, renders: await batches.sinceBaseFromHistory(batchId, base, await batches.decisionsAt(batch.environment, commits)) };
}

/** A batch someone named, which must be well formed and in this project's store. */
export async function requireBatch(project: Project, batchId: string): Promise<RenderBatch> {
  assertBatchId(batchId);
  const batch = await project.batches.getBatch(batchId);
  if (batch === null) throw new SelfieError("unknown-batch", `No batch ${batchId} in this project's local store.`);
  return batch;
}

export const batchDirectory = (project: Project, batchId: string) => path.join(project.directory, "batches", batchId);

/** A new directory for one render, so concurrent reviews never share one. */
export const renderDirectory = (project: Project, id: string) => path.join(project.directory, "render", id);

/** The directories under `root` this would have created itself, newest first. */
async function dated(root: string): Promise<{ readonly name: string; readonly modified: number }[]> {
  const names = await readdir(root).catch(() => [] as string[]);
  const entries = await Promise.all(
    names.filter(isBatchId).map(async (name) => {
      const stats = await stat(path.join(root, name)).catch(() => null);
      return { name, modified: stats?.mtimeMs ?? 0 };
    }),
  );
  return entries.sort((a, b) => b.modified - a.modified);
}

async function dropStale(root: string): Promise<void> {
  const oldest = Date.now() - STALE_MS;
  await Promise.all(
    (await dated(root))
      .filter(({ modified }) => modified < oldest)
      .map(({ name }) => rm(path.join(root, name), { recursive: true, force: true })),
  );
}

/**
 * Keeps the newest batches' directories, and drops render directories left by a crash. Only ever
 * touches names it would have created itself, directly under these two directories.
 */
export async function pruneOutput(project: Project, keepBatchId: string): Promise<void> {
  const batchesRoot = path.join(project.directory, "batches");
  const batches = (await dated(batchesRoot)).filter(({ name }) => name !== keepBatchId);
  await Promise.all(
    batches
      .slice(BATCH_DIRECTORIES_KEPT - 1)
      .map(({ name }) => rm(path.join(batchesRoot, name), { recursive: true, force: true })),
  );
  await dropStale(path.join(project.directory, "render"));
}

/**
 * A private directory per export, so concurrent commands never overwrite each other's images.
 * Drops those of earlier runs of this command after a day.
 */
export async function newExportDirectory(project: Project, kind: "flakes" | "images"): Promise<string> {
  const root = path.join(project.directory, kind);
  await dropStale(root);
  return path.join(root, randomUUID());
}
