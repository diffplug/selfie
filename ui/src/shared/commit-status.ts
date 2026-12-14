// What a commit's status says, from what its batch reads as. See docs/specs/cloud.md -> Commit status.
import { summarizeBatch, type ComparedRender, type Comparison } from "selfie-store";
import { plural } from "./plural.ts";

export type CommitState = "success" | "pending" | "failure";

export interface CommitStatus {
  readonly state: CommitState;
  /** GitHub takes at most 140 characters. */
  readonly description: string;
}

/** A batch's base on the default branch, how the batch compares with its images, and what it still waits for itself. */
export interface SinceBase {
  /** The default branch's name, as the description says it. */
  readonly branch: string;
  /** From `RenderBatches.compareWithBaseReached`: what differs from the base, and nothing else. */
  readonly comparison: Comparison;
  /**
   * From `RenderBatches.compareReached` of the base: how it compares with what its own history approved. Null if every
   * story waiting for approval differs from the base, so none can be inherited.
   */
  readonly approvals: Comparison | null;
}

/**
 * Red if someone has to change the code, yellow if someone has to look, and green if neither. Given its base, only what
 * the branch changed itself keeps it yellow, and what it inherited is counted apart.
 */
export function commitStatusOf(comparison: Comparison, base?: SinceBase): CommitStatus {
  const { failed, undecided, counts } = summarizeBatch(comparison);
  if (failed.length > 0) return { state: "failure", description: `${plural(failed.length, "story", "stories")} failed` };
  if (comparison.batch.storyFilter !== null) return { state: "pending", description: "Filtered render, waiting for a full batch" };
  if (counts.stories === 0) return { state: "pending", description: "No stories rendered, waiting for a full batch" };
  if (undecided.length === 0) {
    return { state: "success", description: counts.stories === 1 ? "1 story matches what's approved" : `${plural(counts.stories, "story", "stories")} match what's approved` };
  }
  if (base === undefined) return { state: "pending", description: `${byState(undecided)}, waiting for approval` };
  const differs = new Set(base.comparison.renders.map(({ story }) => story));
  const waitsAtBase = new Set(base.approvals === null ? [] : summarizeBatch(base.approvals).undecided.map(({ story }) => story));
  const own = undecided.filter(({ story }) => differs.has(story) || !waitsAtBase.has(story));
  const inherited = undecided.length - own.length;
  /** Names the default branch generically if its own name would go past GitHub's limit. */
  const naming = (describe: (branch: string) => string) => {
    const named = describe(base.branch);
    return named.length <= 140 ? named : describe("the default branch");
  };
  if (own.length === 0) {
    const did = (branch: string) => (differs.size === 0 ? `Changes nothing from ${branch}` : "Every change by this branch is approved");
    return { state: "success", description: naming((branch) => `${did(branch)}; ${branch} has ${plural(inherited, "change")} waiting for approval`) };
  }
  const also = (branch: string) => (inherited === 0 ? "" : `, and ${inherited} inherited from ${branch}`);
  return { state: "pending", description: naming((branch) => `${byState(own)} by this branch${also(branch)}, waiting for approval`) };
}

/** "21 changed, 11 added", leaving out a state with none. */
function byState(renders: readonly ComparedRender[]): string {
  const states = (state: string) => renders.filter((render) => render.state === state).length;
  const parts = [["changed", states("changed")], ["added", states("added")], ["removed", states("removed")]] as const;
  return parts
    .filter(([, n]) => n > 0)
    .map(([word, n]) => `${n} ${word}`)
    .join(", ");
}
