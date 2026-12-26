// The review UI's window on a local repository: the library, as the shape its routes want. It reads
// what's been recorded, records decisions on it, and renders only when a page asks it to render.
import { newestRenders, type DecisionKind, type PlacedDecision, type RenderBatch } from "selfie-store";
import { readdir, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { isBuiltStorybook } from "selfie-ui/local";
import { keptStorybookPath, type Note } from "selfie-ui/api";
import { adding, notesKey, notesOf } from "selfie-ui/notes";
import { storybookHash, readStoriesInOrder, readStoryIndex, type RenderProgressEvent } from "selfie-render";
import { batchViews } from "selfie-ui/batch-view";
import type { DecisionTarget, LocalReviewSource, RenderProgress, SessionView, StoriesView, StorybookLink } from "selfie-ui/app";
import { SELFIE } from "selfie-ui/command";
import { resolveRenderSettings, resolveHunkMergeDistance } from "./config.ts";
import { decide } from "./decisions.ts";
import { SelfieError } from "./errors.ts";
import { currentBranch, dirtyPaths, gitUserEmail, headMovedAt, headSha } from "./git.ts";
import { advanceRenderProgress } from "selfie-ui/render-progress";
import { keptIn } from "./kept.ts";
import { localStorageFile, oldKeptFile, projectSlug } from "./paths.ts";
import { approvedSinceOf, sinceBaseOf, batchesAtHead, compareAsReviewed, reachableCommits, requireBatch, type Project } from "./project.ts";

/** A local page's scope: the project's directory's name, which every worktree of a repository shares. */
const scopeOf = (project: Project) => projectSlug(project.repo);

/** What every page on this machine keeps. */
const keptOf = (project: Project) => keptIn(localStorageFile(project.home));

/**
 * Moves what this worktree's pages kept before the store into it: its notes join those under its branch, or with none
 * its commit, as a page now keeps them, and any other key goes in as it is unless the store has another value of it.
 * Deletes the old file once all of it is in, and otherwise leaves in it only what isn't, and refuses. See
 * docs/specs/ui.md -> Kept.
 */
export async function moveOldKept(project: Project): Promise<void> {
  const file = oldKeptFile(project.directory, project.repo.root);
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null) return;
  const [branch, gitSha] = await Promise.all([currentBranch(project.repo), headSha(project.repo)]);
  const kept = keptOf(project);
  // What isn't in the store yet. A key leaves it once its change commits, so a change that throws leaves the file
  // holding just what didn't move, and nothing moved comes back at the next start.
  const left = new Map(Object.entries(JSON.parse(text) as Record<string, string>));
  try {
    for (const [key, value] of [...left]) {
      let differs = false;
      if (key === "selfie:notes:") {
        await kept.change(notesKey(scopeOf(project), { branch, gitSha }), (now) => JSON.stringify(notesOf(value).reduce((all, note) => adding<Note>(note, note.id)(all), notesOf(now))));
      } else {
        await kept.change(key, (now) => {
          differs = now !== null && now !== value;
          return now ?? value;
        });
      }
      if (!differs) left.delete(key);
    }
  } finally {
    if (left.size > 0) await writeFile(file, JSON.stringify(Object.fromEntries(left)));
  }
  if (left.size > 0) throw new Error(`The store keeps another value of ${[...left.keys()].join(", ")}, so ${file} keeps this folder's.`);
  await rm(file, { force: true });
  await rm(`${file}.lock`, { recursive: true, force: true });
  await rmdir(path.dirname(file)).catch(() => undefined);
}

/** Records a batch from a hosted Storybook, of just these stories, or of every one, and says which batch. */
export type RenderStories = (stories: readonly string[] | undefined, onProgress: (progress: RenderProgressEvent) => void) => Promise<string>;

export function localReviewSource(
  project: Project,
  {
    native,
    storybook,
  }: {
    readonly native?: boolean | undefined;
    readonly storybook?: { readonly dir: string; readonly url: string; readonly renderStories?: RenderStories | undefined } | undefined;
  } = {},
): LocalReviewSource {
  const { batches, store, repo } = project;
  const kept = keptOf(project);

  // One at a time from a page, since two can't both be what someone is waiting on. An agent's own
  // `selfie render` isn't held to this: each render has a directory of its own.
  let progress: RenderProgress | null = null;

  /**
   * Hashing a whole built Storybook is too slow for every read of a page, and any change to it,
   * a file's permissions included, changes a file's status time or size.
   */
  let knownStorybook: { readonly stamp: string; readonly hash: Promise<string | null> } | null = null;
  const hostedStorybook = async (dir: string): Promise<string | null> => {
    const files = (await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile());
    const stats = await Promise.all(files.map(async (entry) => {
      const file = path.join(entry.parentPath, entry.name);
      const { ctimeMs, size } = await stat(file).catch(() => ({ ctimeMs: 0, size: 0 }));
      return `${file}:${ctimeMs}:${size}`;
    }));
    const stamp = stats.sort().join();
    if (knownStorybook?.stamp !== stamp) knownStorybook = { stamp, hash: storybookHash(dir) };
    return knownStorybook.hash;
  };

  // Nothing says what a built Storybook was built from, since it may not have been built by Selfie. A built Storybook
  // newer than HEAD's last move can only have come from this commit or from changes made since.
  const builtBeforeHead = async (dir: string): Promise<boolean> => {
    const moved = await headMovedAt(repo);
    return moved !== null && (await stat(path.join(dir, "iframe.html"))).mtimeMs < moved;
  };

  const keptStorybookUrl = async (batchId: string): Promise<string | null> => {
    const kept = storybook === undefined ? null : await project.storybooks.storybookOfBatch(batchId);
    return kept === null ? null : new URL(keptStorybookPath(kept), storybook!.url).href;
  };

  const { toRows, viewOf, approvedSinceView, sinceBaseView } = batchViews({
    batches,
    storybooks: project.storybooks,
    keptStorybookUrl,
    /** The very build that rendered a batch, if that's kept, or else the directory as it stands. */
    storybookFor: async (batchId): Promise<StorybookLink | null> => {
      const kept = await keptStorybookUrl(batchId);
      if (kept !== null) return { url: kept, exactStorybook: true };
      return storybook !== undefined && isBuiltStorybook(storybook.dir) ? { url: storybook.url, exactStorybook: false } : null;
    },
    hunkMergeDistance: () => resolveHunkMergeDistance(repo),
  });

  /** The newest batch recorded on this folder's branch, or at its commit with no branch, which is the one to look at. */
  const latestBatchId = async (): Promise<string | null> => {
    const branch = await currentBranch(repo);
    if (branch !== null) return (await batches.newestFinished(branch))?.id ?? null;
    const settings = await resolveRenderSettings(repo, { native });
    return (await batchesAtHead(project, settings.environmentId)).batches.find(({ finishedAt }) => finishedAt !== null)?.id ?? null;
  };

  return {
    scope: scopeOf(project),
    folder: path.basename(repo.root),

    async session(known): Promise<SessionView> {
      const [latest, { version, values }] = await Promise.all([latestBatchId(), kept.read(known)]);
      return { latestBatchId: latest, version, kept: values };
    },

    keep: (key, value) => kept.change(key, () => value),

    batchView: async (batchId) => viewOf(await compareAsReviewed(project, batchId), await gitUserEmail(repo)),

    async storiesView(): Promise<StoriesView> {
      const settings = await resolveRenderSettings(repo, { native });
      const { head, batches } = await batchesAtHead(project, settings.environmentId);
      const finished = batches.filter(({ status }) => status !== "recording");
      const built = storybook !== undefined && isBuiltStorybook(storybook.dir);
      const index = built ? await readStoriesInOrder(storybook.dir) : [];

      // Batches that reach the same commits see the same decisions, and a filtered render at a time can make many batches.
      const decisions = new Map<string, Promise<readonly PlacedDecision[]>>();
      const rowsOf = async (batch: RenderBatch) => {
        const commits = await reachableCommits(project, batch);
        const reach = commits.join();
        if (!decisions.has(reach)) decisions.set(reach, project.batches.decisionsAt(batch.environment, commits));
        return (await project.batches.compareFromHistory(batch.id, await decisions.get(reach)!, { includeUnchanged: true })).renders;
      };
      const renders = await newestRenders(finished, rowsOf, index.length > 0 ? new Set(index.map(({ id }) => id)) : undefined);

      const renderable = built && head !== null && storybook.renderStories !== undefined;
      const hosted = built && (renderable || renders.size > 0) ? await hostedStorybook(storybook.dir) : null;
      const uncommitted = storybook === undefined ? [] : await dirtyPaths(repo);
      const staleBuild = renderable && !(await project.checkBuild({ dir: storybook.dir, hash: hosted, gitSha: head, dirty: uncommitted, mode: "inspect" }));
      const storybooks = new Map<string, string | null>();
      const buildOf = async (batchId: string) => {
        if (!storybooks.has(batchId)) storybooks.set(batchId, await project.storybooks.storybookOfBatch(batchId));
        return storybooks.get(batchId)!;
      };
      const listed = index.length > 0 ? index : [...renders.keys()].sort().map((id) => ({ id, title: "", name: id }));
      return {
        head,
        branch: await currentBranch(repo),
        storybookUrl: built ? storybook.url : null,
        viewport: settings.environment.viewport,
        stories: await Promise.all(
          listed.map(async ({ id: story, title, name }) => {
            const found = renders.get(story);
            if (found === undefined) return { story, title, name, render: null };
            const { batch, row } = found;
            const build = await buildOf(batch.id);
            return {
              story,
              title,
              name,
              render: {
                batchId: batch.id,
                state: row.state,
                decision: row.decision,
                imageHash: row.imageHash,
                renderedAt: batch.startedAt,
                dirty: batch.dirty,
                fromHostedStorybook: hosted === null || build === null ? null : build === hosted,
              },
            };
          }),
        ),
        newestBatchId: finished[0]?.id ?? null,
        canRender: renderable && !staleBuild,
        setup:
          storybook === undefined
            ? null
            : {
                storybookDir: path.relative(repo.root, storybook.dir) || ".",
                buildCommand: settings.buildCommand,
                uncommitted,
                staleBuild,
                builtBeforeHead: built && head !== null && (await builtBeforeHead(storybook.dir)),
                usesDocker: settings.environment.runner.kind === "container",
              },
      };
    },

    reviews: async () => null,

    async render(stories) {
      if (storybook === undefined || storybook.renderStories === undefined || !isBuiltStorybook(storybook.dir)) {
        throw new SelfieError("render-failed", "This server has no built Storybook to render a story from.");
      }
      if (progress !== null) throw new SelfieError("render-busy", "A render is already running here. Try again once it's done.");
      progress = { total: new Set(stories).size, finished: 0, startedAtMs: Date.now(), firstStoryStartedAtMs: null };
      const onProgress = (event: RenderProgressEvent) => {
        if (progress !== null) progress = advanceRenderProgress(progress, event, Date.now());
      };
      try {
        const index = new Set((await readStoryIndex(storybook.dir)).map(({ id }) => id));
        const unknown = stories.find((story) => !index.has(story));
        if (unknown !== undefined) throw new SelfieError("unknown-story", `The hosted Storybook has no story ${unknown}.`);
        // Every story is a whole batch, which can say what's been removed, and not a filtered one that can't.
        return { batchId: await storybook.renderStories(new Set(stories).size === index.size ? undefined : stories, onProgress) };
      } catch (error) {
        if (error instanceof SelfieError && error.code === "unknown-story") throw error;
        if (error instanceof SelfieError && error.code === "stale-build") {
          throw new SelfieError("render-failed", `The Storybook may be out of date. Finish rebuilding it and retry, or restart Selfie with ${SELFIE} --no-build if this output is current.`);
        }
        throw new SelfieError("render-failed", `That didn't render: ${(error as Error).message}`);
      } finally {
        progress = null;
      }
    },

    renderProgress: async () => progress,

    async batchContext(batchId) {
      await requireBatch(project, batchId);
      const [head, branch] = await Promise.all([headSha(repo), currentBranch(repo)]);
      // Which pull request a branch has is GitHub's to say, and only the cloud asks it.
      return { head, branch, pullRequest: null };
    },

    async unchanged(batchId) {
      const { renders: compared } = await compareAsReviewed(project, batchId, { includeUnchanged: true });
      return toRows(compared.filter(({ state }) => state === "unchanged"));
    },

    approvedSince: async (batchId) => approvedSinceView(await approvedSinceOf(project, batchId)),
    sinceBase: async (batchId) => sinceBaseView(await sinceBaseOf(project, batchId)),

    async decide(batchId: string, decision: DecisionKind, targets: readonly DecisionTarget[]) {
      const actor = await gitUserEmail(repo);
      if (actor === null) throw new SelfieError("no-actor", "Git doesn't say who you are, so no decision was recorded. Set git config user.email.");
      const { comparison } = await decide(project, { batchId, decision, actor, stories: { targets } });
      return viewOf(comparison, actor);
    },

    image: (hash) => store.getImage(hash),

    // Only what `selfie review`, or a page, kept. A miss is worked out by whoever asked, never here.
    derived: (tag, pairs) => project.derived.getEach(pairs, tag),
    // What a page worked out, kept as it sent it: whoever reads it checks it, as with what `selfie push` sends.
    keepDerived: (pair, tag, bytes) => project.derived.put(pair, tag, bytes),
    // A live story as the person's browser showed it, for an agent to open with `selfie image`.
    keepCapture: async (png) => (await store.putImage(png)).hash,
  };
}
