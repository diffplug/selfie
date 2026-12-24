// What the CLI prints, as pure functions from the library's results. All command wording lives
// here, since none of it belongs in anything a store or a UI would keep.
import { finishedBy, offeredCrosscuts, type ScannedRow } from "selfie-ui/crosscuts";
import { SELFIE } from "selfie-ui/command";
import { reviewHashOf } from "./decisions.ts";
import { groupHunks } from "selfie-ui/hunks";
import { baselineName, type GivenBaseline, type RenderBatchResult, type ReviewResult, type StoryDiff } from "./review.ts";
import { summarizeBatch } from "selfie-store";

const DIRTY_PATHS_SHOWN = 20;

const comparedWith = (given: GivenBaseline | null) =>
  given === null ? { source: "approvals", sha: null, batch: null } : { source: "given", sha: given.sha ?? null, batch: given.batch ?? null };

function reviewNext({ comparison, given, differences }: ReviewResult, reviewHash: string | null, grouped = false) {
  const { batch } = comparison;
  const shown = summarizeBatch(comparison);
  const next: string[] = [];
  const against = given === null ? "" : ` --baseline ${baselineName(given)}`;
  if (grouped) next.push(`Inspect all image pairs with ${SELFIE} review ${batch.id}${against}. Each group shows one example of the repeated pixels.`);
  if (differences.some(({ state }) => state === "changed")) {
    next.push(`Highlight a change with ${SELFIE} diff ${batch.id} <story>${against}`);
  }
  if (given !== null) next.push(`This compared with ${baselineName(given)} for this review alone. selfie approve still decides on what differs from what history has approved.`);
  if (!grouped && reviewHash !== null && shown.counts.undecided > 0) next.push(`After inspecting the images, use ${SELFIE} approve ${batch.id} --review ${reviewHash} --all, or replace --all with --story <pattern>. A decision changes the review hash, so run ${SELFIE} review ${batch.id} again before the next one.`);
  if (given === null && shown.failed.length > 0) next.push("Stories that failed to render have no image to approve. Fix them and review again.");
  return next;
}

/** The full document `selfie review` prints. */
export function buildReviewDocument(result: ReviewResult) {
  const { comparison, given, hunkMergeDistance, dirtyPaths, differences, failures, warnings } = result;
  const { batch } = comparison;
  const shown = summarizeBatch(comparison);
  const reviewHash = given === null ? reviewHashOf(comparison) : null;
  return {
    // 2 took out each difference's `diff`, a diff image's path, which `selfie diff` paints on demand.
    schemaVersion: 2,
    reviewHash,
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
    differences: differences.map(({ hunkKeys: _, ...difference }) => ({
      ...difference,
      hunkGroups:
        difference.pixelDiff === null
          ? null
          : groupHunks(difference.pixelDiff.hunks, hunkMergeDistance).map(({ current, golden, kind }) => ({ current, golden, kind })),
    })),
    failures,
    warnings,
    next: reviewNext(result, reviewHash),
  };
}

/** Only collapse a story if every hunk matches an exact repeated change. Even one more
 * pixel outside those changes keeps the entire story in the individual differences. */
export function compactReview(result: ReviewResult, full: ReturnType<typeof buildReviewDocument>) {
  const scans: ScannedRow[] = [];
  for (const { story, state, decision, imageHash, goldenHash, pixelDiff, hunkKeys } of result.differences) {
    if (pixelDiff === null || imageHash === null || goldenHash === null) continue;
    scans.push({
      row: { story, state, decision, imageHash, goldenHash, failure: null, goldenViewport: null, goldenStorybookUrl: null },
      diff: pixelDiff,
      keys: hunkKeys,
    });
  }
  const repeated = offeredCrosscuts(scans, new Set());
  const grouped = new Set(finishedBy(scans, new Set(repeated.map(({ key }) => key))).map(({ story }) => story));
  const byStory = new Map(result.differences.map((difference) => [difference.story, difference]));
  const groups = repeated.map(({ kind, examples }) => {
    const { story, golden, current } = examples[0]!;
    const images = byStory.get(story)!;
    return {
      kind,
      stories: examples.map(({ story }) => story),
      example: { story, golden: images.golden, current: images.current, goldenBoxes: golden.boxes, currentBoxes: current.boxes },
    };
  });
  const { schemaVersion: _, differences, blockers, next, ...common } = full;
  return {
    format: "compact",
    schemaVersion: 1,
    ...common,
    blockerCount: blockers.length,
    groupedStories: grouped.size,
    groups,
    individualBlockers: blockers.filter(({ story }) => story === null || !grouped.has(story)),
    individualDifferences: differences.filter(({ story }) => !grouped.has(story)),
    next: grouped.size === 0 ? next : reviewNext(result, full.reviewHash, true),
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
    next: [`See what it changed: ${SELFIE} review ${batch.id}`, `Compare it with another batch: ${SELFIE} review ${batch.id} --baseline <batch>`],
  };
}
