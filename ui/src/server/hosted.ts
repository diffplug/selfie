// The review routes' window on a project in the cloud. It reads what's been pushed, and it can't render,
// decode an image, or ask Git, so it asks the store what a commit reaches, and is given diffs by whoever
// could work them out. See docs/specs/cloud.md.
import {
  exactRows,
  newestRenders,
  staleDecisionMessage,
  summarizeBatch,
  type BuiltStorybooks,
  type Comparison,
  type DecisionKind,
  type ReceivingStore,
  type RenderBatch,
  type RenderBatches,
  type RenderState,
  type StoredDiffs,
} from "selfie-store";
import {
  keptStorybookPath,
  type BatchView,
  type DecisionTarget,
  type FeedbackView,
  type ListedStory,
  type OpenPullRequest,
  type PixelDiff,
  type ReviewedBatch,
  type ReviewSource,
  type ReviewsView,
  type StoriesView,
} from "../shared/api.ts";
import { commitStatusOf, type CommitStatus } from "../shared/commit-status.ts";
import { batchViews, type BatchViews } from "./batch-view.ts";

/** Nothing in the cloud reads a project's own config, so it groups hunks as a project does by default. */
const HUNK_MERGE_DISTANCE = 12;

const refusal = (code: string, message: string) => Object.assign(new Error(message), { code });

export interface HostedProject {
  readonly batches: RenderBatches;
  readonly storybooks: BuiltStorybooks;
  readonly store: ReceivingStore;
  readonly diffs: StoredDiffs;
  readonly name: string;
  readonly defaultBranch: string;
  /** Where this project's kept built Storybooks are, on an origin of their own, ending in no slash. */
  readonly storybookBase: string;
  /** Its open pull requests, most recently updated first, or null if they can't be known now. */
  readonly pullRequests: () => Promise<readonly OpenPullRequest[] | null>;
}

/** What a project's pages share from one request to the next, since kept built Storybooks never change. */
export function hostedViews(project: HostedProject): BatchViews {
  const { batches, storybooks } = project;
  const keptStorybookUrl = async (batchId: string) => {
    const kept = await storybooks.storybookOfBatch(batchId);
    return kept === null ? null : `${project.storybookBase}${keptStorybookPath(kept)}`;
  };
  return batchViews({
    batches,
    storybooks,
    keptStorybookUrl,
    storybookFor: async (batchId) => {
      const url = await keptStorybookUrl(batchId);
      return url === null ? null : { url, exactStorybook: true };
    },
    hunkMergeDistance: async () => HUNK_MERGE_DISTANCE,
  });
}

/**
 * What a commit's status says from one of its batches, given every batch at that commit. A yellow one tells apart what
 * the branch changed from what it inherited from its base on the default branch, so only a yellow one asks for the base,
 * and not when the commit has a batch of the default branch, which is then its own base. See docs/specs/cloud.md -> Commit status.
 */
export async function statusOfBatch(
  { batches, defaultBranch }: Pick<HostedProject, "batches" | "defaultBranch">,
  batch: RenderBatch,
  atCommit: readonly RenderBatch[],
  known?: Comparison,
): Promise<CommitStatus> {
  const comparison = known?.batch.id === batch.id ? known : await batches.compareReached(batch.id);
  const alone = commitStatusOf(comparison);
  if (alone.state !== "pending" || atCommit.some(({ branch }) => branch === defaultBranch)) return alone;
  const found = await batches.compareWithBaseReached(batch.id, defaultBranch);
  return found === null ? alone : commitStatusOf(comparison, { branch: defaultBranch, comparison: found.comparison });
}

export function hostedReviewSource(
  project: HostedProject,
  views: BatchViews,
  { actor, decided }: {
    /** Who's asking, which only what depends on it asks for, since knowing costs the auth adapter a request, and a page asks for hundreds of images at once. */
    readonly actor: () => Promise<string | null>;
    readonly decided: (comparison: Comparison) => Promise<void>;
  },
): ReviewSource {
  const { batches, storybooks, store, diffs } = project;

  const notHere = (): never => {
    throw refusal("read-only", "Notes and rendering are only in selfie ui, on your own machine.");
  };
  const feedback = async (): Promise<FeedbackView> => ({ folder: project.name, notes: [], agentWaiting: false, latestBatchId: null });

  /** A batch, and what its commit's status says, given every batch at its commit, which are found if not given. */
  const reviewed = async (batch: RenderBatch | null, atCommit?: readonly RenderBatch[]): Promise<ReviewedBatch> =>
    batch === null ? null : { id: batch.id, gitSha: batch.gitSha, status: await statusOfBatch(project, batch, atCommit ?? (await batches.batchesAt(batch.gitSha, batch.environment))) };

  return {
    async batchView(batchId): Promise<BatchView> {
      const [comparison, who] = await Promise.all([batches.compareReached(batchId), actor()]);
      return views.viewOf(comparison, who);
    },
    async batchContext(batchId) {
      const [batch, open] = await Promise.all([batches.getBatch(batchId), project.pullRequests()]);
      if (batch === null) throw refusal("unknown-batch", `No batch ${batchId}.`);
      // There's no checkout here for a batch to be behind. A fork's branch is none of this repository's.
      const pullRequest = open?.find((pull) => !pull.fromFork && pull.branch === batch.branch) ?? null;
      return { head: batch.gitSha, branch: batch.branch, pullRequest };
    },
    async unchanged(batchId) {
      const { renders } = await batches.compareReached(batchId, { includeUnchanged: true });
      return views.toRows(renders.filter(({ state }) => state === "unchanged"));
    },
    approvedSince: async (batchId) => views.approvedSinceView(await batches.approvedSinceReached(batchId, project.defaultBranch)),
    sinceBase: async (batchId) => views.sinceBaseView(await batches.sinceBaseReached(batchId, project.defaultBranch)),
    async decide(batchId: string, decision: DecisionKind, targets: readonly DecisionTarget[]) {
      const who = await actor();
      if (who === null) throw refusal("not-signed-in", "Sign in to approve or reject.");
      const before = await batches.compareReached(batchId);
      const { stale } = exactRows(summarizeBatch(before).inFilter, targets);
      if (stale > 0) throw refusal("stale-decision", staleDecisionMessage(stale));
      const { batch } = before;
      await batches.decide({ environment: batch.environment, decision, actor: who, renders: targets, on: { batchId, gitSha: batch.gitSha } });
      const after = await batches.compareReached(batchId);
      await decided(after);
      return views.viewOf(after, who);
    },
    async storiesView(): Promise<StoriesView> {
      const batch = (await batches.newestFinished(project.defaultBranch)) ?? (await batches.newestFinished());
      if (batch === null) return { head: null, branch: project.defaultBranch, storybookUrl: null, viewport: { width: 1200, height: 900 }, stories: [], newestBatchId: null, canRender: false, setup: null };
      const { renders } = await batches.compareReached(batch.id, { includeUnchanged: true });
      const found = await newestRenders([batch], async () => renders);
      const kept = await storybooks.storybookOfBatch(batch.id);
      const index = kept === null ? [] : await views.storiesOfKept(kept);
      const listed = index.length > 0 ? index : [...found.keys()].sort().map((id) => ({ id, title: "", name: id }));
      const stories: ListedStory[] = listed.map(({ id: story, title, name }) => {
        const render = found.get(story);
        return {
          story,
          title,
          name,
          render: render === undefined ? null : { batchId: batch.id, state: render.row.state as RenderState, decision: render.row.decision, renderedAt: batch.startedAt, dirty: batch.dirty, fromHostedStorybook: kept === null ? null : true },
        };
      });
      return {
        head: batch.gitSha,
        branch: batch.branch,
        storybookUrl: kept === null ? null : `${project.storybookBase}${keptStorybookPath(kept)}`,
        viewport: batch.viewport,
        stories,
        newestBatchId: batch.id,
        canRender: false,
        setup: null,
      };
    },
    async reviews(): Promise<ReviewsView> {
      const ofDefaultBranch = async () => {
        const batch = await batches.newestFinished(project.defaultBranch);
        // The default branch's own batch is at its commit, so it's its own base.
        return reviewed(batch, batch === null ? [] : [batch]);
      };
      const [open, defaultBatch] = await Promise.all([project.pullRequests(), ofDefaultBranch()]);
      // A pull request from the default branch itself is that branch's row already, and a fork's branch is none of this repository's.
      const pullRequests =
        open === null
          ? null
          : await Promise.all(
              open
                .filter((pull) => pull.fromFork || pull.branch !== project.defaultBranch)
                .map(async (pullRequest) => ({ pullRequest, batch: pullRequest.fromFork ? null : await reviewed(await batches.newestFinished(pullRequest.branch)) })),
            );
      return { defaultBranch: { branch: project.defaultBranch, batch: defaultBatch }, pullRequests };
    },
    render: async () => notHere(),
    renderProgress: async () => null,
    feedback,
    addNote: async () => notHere(),
    removeNote: async () => notHere(),
    answerNote: async () => notHere(),
    resolveNote: async () => notHere(),
    sendNotes: async () => notHere(),
    image: (hash) => store.getImage(hash),
    derived: (tag, pairs) => diffs.derivedOf(pairs, tag),
    // Not yet: a cloud page works out what it lacks every time, until this is opened to whoever may decide.
    keepDerived: async () => {
      throw refusal("read-only", "Only selfie ui keeps what a page works out, on your own machine.");
    },
    async diffStats(current, golden) {
      const stats = await diffs.stats(current, golden);
      return stats === null ? null : (JSON.parse(stats) as PixelDiff);
    },
    diffImage: (current, golden) => diffs.image(current, golden),
  };
}
