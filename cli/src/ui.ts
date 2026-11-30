// The review UI's window on a local repository: the library, as the shape its routes want. It reads
// what's been recorded, records decisions on it, and renders only when a page asks it to render.
import { newestRenders, type DecisionKind, type PlacedDecision, type RenderBatch } from "selfie-store";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { isBuiltStorybook } from "selfie-ui/local";
import { keptStorybookPath } from "selfie-ui/api";
import { storybookHash, readStoriesInOrder, readStoryIndex, type RenderProgressEvent } from "selfie-render";
import { batchViews } from "selfie-ui/batch-view";
import type { DecisionTarget, FeedbackView, NewNote, RenderProgress, ReviewSource, StoriesView, StorybookLink } from "selfie-ui/app";
import { resolveRenderSettings, resolveHunkMergeDistance } from "./config.ts";
import { decide } from "./decisions.ts";
import { diffToPng, type PixelDiff } from "./diff.ts";
import { SelfieError } from "./errors.ts";
import { currentBranch, dirtyPaths, gitUserEmail, headMovedAt, headSha } from "./git.ts";
import { isOpenNote } from "selfie-ui/notes";
import { advanceRenderProgress } from "selfie-ui/render-progress";
import { sentNotes, textForAgent } from "./notes.ts";
import { approvedSinceOf, sinceBaseOf, batchesAtHead, compareAsReviewed, reachableCommits, readReviewCache, requireBatch, type Project } from "./project.ts";

/** Files read at once for one bulk read of derived blobs. */
const DERIVED_READS_AT_ONCE = 16;

/** Each is about 20 KB of PNG. This is a reviewer going back and forth, not a cache of a batch. */
const DIFFS_KEPT = 32;

/** Records a batch from a hosted Storybook, of just these stories, or of every one, and says which batch. */
export type RenderStories = (stories: readonly string[] | undefined, onProgress: (progress: RenderProgressEvent) => void) => Promise<string>;

export function localReviewSource(
  project: Project,
  { native, storybook }: { readonly native?: boolean | undefined; readonly storybook?: { readonly dir: string; readonly url: string; readonly renderStories?: RenderStories | undefined } | undefined } = {},
): ReviewSource {
  const { batches, store, repo } = project;

  // One at a time from a page, since two can't both be what someone is waiting on. An agent's own
  // `selfie render` isn't held to this: each render has a directory of its own.
  let progress: RenderProgress | null = null;

  /** Hashing a whole built Storybook is too slow for every read of a page, and any change to it changes a file's time or size. */
  let knownStorybook: { readonly stamp: string; readonly hash: Promise<string | null> } | null = null;
  const hostedStorybook = async (dir: string): Promise<string | null> => {
    const files = (await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile());
    const stats = await Promise.all(files.map(async (entry) => {
      const file = path.join(entry.parentPath, entry.name);
      const { mtimeMs, size } = await stat(file).catch(() => ({ mtimeMs: 0, size: 0 }));
      return `${file}:${mtimeMs}:${size}`;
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

  /** The very build that rendered a batch, if that's kept, or else the directory as it stands. */
  const storybookFor = async (batchId: string): Promise<StorybookLink | null> => {
    const kept = await keptStorybookUrl(batchId);
    if (kept !== null) return { url: kept, exactStorybook: true };
    return storybook !== undefined && isBuiltStorybook(storybook.dir) ? { url: storybook.url, exactStorybook: false } : null;
  };

  /** A corrupt cache costs only pixel stats in a list, so it isn't worth failing a page over. */
  const cachedDiffs = async (batchId: string): Promise<ReadonlyMap<string, PixelDiff>> => {
    const cache = await readReviewCache(project, batchId).catch(() => null);
    return new Map(
      (cache?.differences ?? []).flatMap(({ story, pixelDiff }) => (pixelDiff === null ? [] : [[story, pixelDiff]])),
    );
  };

  const { toRows, viewOf, approvedSinceView, sinceBaseView } = batchViews({
    batches,
    storybooks: project.storybooks,
    keptStorybookUrl,
    storybookFor,
    pixelDiffs: cachedDiffs,
    hunkMergeDistance: () => resolveHunkMergeDistance(repo),
  });

  /** Diffs by content, so any batch that compares these two images shares the work. */
  const diffs = new Map<string, Promise<{ diff: PixelDiff; png: Uint8Array } | null>>();

  const feedback = async (): Promise<FeedbackView> => ({
    folder: path.basename(repo.root),
    notes: await project.notes.list(),
    agentWaiting: await project.notes.isWaiting(),
    latestBatchId: await project.notes.latestBatch(),
  });

  const requireActor = async (consequence: string) => {
    const actor = await gitUserEmail(repo);
    if (actor === null) throw new SelfieError("no-actor", `Git doesn't say who you are, so ${consequence}. Set git config user.email.`);
    return actor;
  };

  const diff = (current: string, golden: string): Promise<{ diff: PixelDiff; png: Uint8Array } | null> => {
    const key = `${current}/${golden}`;
    const known = diffs.get(key);
    if (known !== undefined) {
      // Newest last, so the oldest is the one to drop.
      diffs.delete(key);
      diffs.set(key, known);
      return known;
    }
    // Kept while it's working too, since a page asks for a diff's stats and its image at once.
    const working = (async () => {
      const [currentImage, goldenImage] = await Promise.all([store.getPixels(current), store.getPixels(golden)]);
      return currentImage === null || goldenImage === null ? null : diffToPng(currentImage, goldenImage);
    })();
    diffs.set(key, working);
    for (const oldest of diffs.keys()) {
      if (diffs.size <= DIFFS_KEPT) break;
      diffs.delete(oldest);
    }
    const forget = () => void diffs.delete(key);
    working.then((result) => {
      if (result === null) forget();
    }, forget);
    return working;
  };

  return {
    feedback,

    async addNote(note: NewNote) {
      await requireBatch(project, note.batchId);
      await project.notes.add(note, await requireActor("this note wasn't saved"));
      return feedback();
    },

    async removeNote(id: number) {
      await project.notes.removeDraft(id);
      return feedback();
    },

    async answerNote(id: number, text: string, batchId: string) {
      await requireBatch(project, batchId);
      await project.notes.answer(id, text, await requireActor("this answer wasn't saved"), batchId);
      return feedback();
    },

    async resolveNote(id: number) {
      await project.notes.resolve(id);
      return feedback();
    },

    async sendNotes(via) {
      if (via === "agent" && !(await project.notes.isWaiting())) {
        throw new SelfieError("no-agent-waiting", "The agent stopped waiting, so nothing was sent. Copy these for an agent instead.");
      }
      await project.notes.send();
      // The person has what's been sent in hand now, so nobody is waiting for it.
      if (via === "copy") await project.notes.markDelivered();
      const view = await feedback();
      return { feedback: view, text: textForAgent(sentNotes(view.notes).filter(isOpenNote), view.folder) };
    },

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

      // Hashing a whole build isn't worth it until there's a render to compare it with.
      const hosted = built && renders.size > 0 ? await hostedStorybook(storybook.dir) : null;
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
                renderedAt: batch.startedAt,
                dirty: batch.dirty,
                fromHostedStorybook: hosted === null || build === null ? null : build === hosted,
              },
            };
          }),
        ),
        newestBatchId: finished[0]?.id ?? null,
        canRender: built && head !== null && storybook.renderStories !== undefined,
        setup:
          storybook === undefined
            ? null
            : {
                storybookDir: path.relative(repo.root, storybook.dir) || ".",
                buildCommand: settings.buildCommand,
                uncommitted: await dirtyPaths(repo),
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
      return toRows(
        batchId,
        compared.filter(({ state }) => state === "unchanged"),
      );
    },

    approvedSince: async (batchId) => approvedSinceView(await approvedSinceOf(project, batchId)),
    sinceBase: async (batchId) => sinceBaseView(await sinceBaseOf(project, batchId)),

    async decide(batchId: string, decision: DecisionKind, targets: readonly DecisionTarget[]) {
      const actor = await requireActor("no decision was recorded");
      const { comparison } = await decide(project, { batchId, decision, actor, stories: { targets } });
      return viewOf(comparison, actor);
    },

    image: (hash) => store.getImage(hash),

    // Only what `selfie review`, or a page, kept. A miss is worked out by whoever asked, never here.
    derived: (tag, pairs) => project.diffs.derivedOf(pairs, tag, DERIVED_READS_AT_ONCE),

    diffStats: async (current, golden) => (await diff(current, golden))?.diff ?? null,
    diffImage: async (current, golden) => (await diff(current, golden))?.png ?? null,
  };
}
