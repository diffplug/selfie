// What the CLI prints, as pure functions from the library's results. All command wording lives
// here, since none of it belongs in anything a store or a UI would keep.
import { groupHunks } from "selfie-ui/hunks";
import { baselineName, type GivenBaseline, type RenderBatchResult, type ReviewResult, type StoryDiff } from "./review.ts";
import { summarizeBatch, type BatchSummary } from "selfie-store";

const DIRTY_PATHS_SHOWN = 20;

const comparedWith = (given: GivenBaseline | null) =>
  given === null ? { source: "approvals", sha: null, batch: null } : { source: "given", sha: given.sha ?? null, batch: given.batch ?? null };

function nextSteps({ comparison, given, differences }: ReviewResult, checked: BatchSummary): string[] {
  const { id: batchId } = comparison.batch;
  const steps: string[] = [];
  if (differences.some(({ state }) => state === "changed")) {
    const against = given === null ? "" : ` --baseline ${baselineName(given)}`;
    steps.push(`For a picture of what changed in a story, highlighted on its current image: selfie diff ${batchId} <story>${against}`);
  }
  if (given !== null) {
    steps.push(`This compared with ${baselineName(given)} for this review alone. selfie approve still decides on what differs from what history has approved.`);
    return steps;
  }
  if (checked.counts.undecided > 0) {
    steps.push(`Look at the images, then: selfie approve ${batchId} --all, or with --story <pattern>, or selfie reject.`);
  }
  if (checked.failed.length > 0) steps.push("Stories that failed to render have no image to approve. Fix them and review again.");
  return steps;
}

/** The one document `selfie review` prints. */
export function buildReviewDocument(result: ReviewResult) {
  const { comparison, given, hunkMergeDistance, dirtyPaths, differences, failures, warnings } = result;
  const { batch } = comparison;
  const shown = summarizeBatch(comparison);
  return {
    // 2 took out each difference's `diff`, a diff image's path, which `selfie diff` paints on demand.
    schemaVersion: 2,
    batchId: batch.id,
    reusedFromBatch: batch.reusedFromBatch,
    gitSha: batch.gitSha,
    dirty: batch.dirty,
    dirtyPaths: dirtyPaths.slice(0, DIRTY_PATHS_SHOWN),
    comparedWith: comparedWith(given),
    environment: batch.environment,
    filter:
      batch.storyFilter === null
        ? null
        : { patterns: batch.storyFilter.patterns, notRendered: shown.notRendered.length },
    counts: shown.counts,
    blockers: shown.blockers,
    differences: differences.map((difference) => ({
      ...difference,
      hunkGroups:
        difference.pixelDiff === null
          ? null
          : groupHunks(difference.pixelDiff.hunks, hunkMergeDistance).map(({ current, golden, kind }) => ({ current, golden, kind })),
    })),
    failures,
    warnings,
    next: nextSteps(result, shown),
  };
}

/** The one document `selfie diff` prints. */
export function buildDiffDocument({ batchId, story, given, imageHash, goldenHash, diff, pixelDiff }: StoryDiff) {
  return { schemaVersion: 1, batchId, story, comparedWith: comparedWith(given), imageHash, goldenHash, diff, pixelDiff };
}

/** The one document `selfie render` prints. It only says what was recorded: judging it is `selfie review`'s. */
export function buildRenderDocument({ batch, dirtyPaths, warnings }: RenderBatchResult) {
  return {
    schemaVersion: 1,
    batchId: batch.id,
    gitSha: batch.gitSha,
    dirty: batch.dirty,
    dirtyPaths: dirtyPaths.slice(0, DIRTY_PATHS_SHOWN),
    environment: batch.environment,
    status: batch.status,
    failedCount: batch.failedCount,
    warnings,
    next: [`See what it changed: selfie review ${batch.id}`, `Compare it with another batch: selfie review ${batch.id} --baseline <batch>`],
  };
}
