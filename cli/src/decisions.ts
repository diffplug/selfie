// Deciding on a batch, from what the store knows about it, whether or not its exported images are
// still on disk.
import { createHash } from "node:crypto";
import { filterStories } from "selfie-render";
import { exactRows, takesDecision, staleDecisionMessage, summarizeBatch, type ComparedRender, type Comparison, type DecisionKind } from "selfie-store";
import type { DecisionTarget } from "selfie-ui/app";
import { SELFIE } from "selfie-ui/command";
import { SelfieError } from "./errors.ts";
import { compareAsReviewed, type Project } from "./project.ts";

export interface DecideRequest {
  readonly batchId: string;
  readonly decision: DecisionKind;
  readonly actor: string;
  /** Pin this decision to one particular review, even if another caller has reviewed since. */
  readonly reviewHash?: string | undefined;
  /**
   * Everything changed, added, or removed, those whose story IDs match these patterns, or exactly these
   * images, for a caller that showed them, which refuses all of them if any is out of date.
   */
  readonly stories: "all" | readonly string[] | { readonly targets: readonly DecisionTarget[] };
}

export interface DecideResult {
  /** The renders that took the decision. */
  readonly decided: readonly ComparedRender[];
  /** What was selected, but can't take this one: it failed to render, or there's no approval here to undo. */
  readonly skipped: readonly ComparedRender[];
  /** Patterns that matched nothing, which a caller shouldn't read as a decision made. */
  readonly unmatchedPatterns: readonly string[];
  /** The batch as it stands after this decision. */
  readonly comparison: Comparison;
}

/** Stable across machines and exports. A bare --all may follow a partial approval, so only
 * an explicitly supplied review hash also checks who decided what in the meantime. */
export function reviewHashOf(comparison: Comparison, includeDecisions = true): string {
  const rows = summarizeBatch(comparison).inFilter.filter(({ state }) => state !== "unchanged");
  const hash = createHash("sha256").update(comparison.batch.id);
  for (const { story, state, imageHash, goldenHash, decision } of rows) {
    const verdict = includeDecisions && decision !== null ? [decision.decision, decision.actor, decision.at] : null;
    hash.update(JSON.stringify([story, state, imageHash, goldenHash, verdict]));
  }
  return hash.digest("hex");
}

export async function decide(project: Project, { batchId, decision, actor, stories, reviewHash }: DecideRequest): Promise<DecideResult> {
  const patterns = stories === "all" || "targets" in stories ? null : stories;
  // Unchanged rows only say whether a pattern matched anything.
  const before = await compareAsReviewed(project, batchId, { includeUnchanged: patterns !== null });
  // Compare and select from the very same read. A later change can never add a target to this write.
  const expected = reviewHash ?? (stories === "all" ? await project.reviews.find(batchId) : null);
  if (expected !== null && expected !== reviewHashOf(before, reviewHash !== undefined)) {
    throw new SelfieError("stale-decision", `This batch no longer matches that review. Nothing was decided. Run ${SELFIE} review ${batchId} and look again.`);
  }
  const renders = summarizeBatch(before).inFilter;
  const matching =
    patterns === null
      ? null
      : filterStories(
          renders.map((render) => ({ ...render, id: render.story })),
          patterns,
        );
  // Exactly these rows, each still holding the image named, or nothing is decided.
  const exact = stories !== "all" && "targets" in stories ? exactRows(renders, stories.targets) : null;
  if (exact !== null && exact.stale > 0) throw new SelfieError("stale-decision", staleDecisionMessage(exact.stale));
  const chosen = (exact?.rows ?? matching?.stories ?? renders).filter(({ state }) => state !== "unchanged");
  const decided = chosen.filter((render) => takesDecision(decision, render));
  const { batch } = before;
  await project.batches.decide({
    environment: batch.environment,
    decision,
    actor,
    renders: decided,
    on: { batchId, gitSha: batch.gitSha },
  });
  return {
    decided,
    skipped: chosen.filter((render) => !decided.includes(render)),
    unmatchedPatterns: matching?.unmatched ?? [],
    comparison: await compareAsReviewed(project, batchId),
  };
}
