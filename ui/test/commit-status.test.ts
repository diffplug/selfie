import { describe, expect, it } from "vitest";
import type { ComparedRender, Comparison, RenderBatch, RenderState } from "selfie-store";
import { commitStatusOf } from "../src/shared/commit-status.ts";

const batch = { id: "head", storyFilter: null } as RenderBatch;
const render = (story: string, state: RenderState, decision: ComparedRender["decision"] = null): ComparedRender => ({
  story,
  state,
  imageHash: state === "removed" ? null : `${story}-image`,
  goldenHash: state === "added" ? null : `${story}-golden`,
  failure: state === "failed" ? "Boom" : null,
  decision,
});
const comparison = (renders: readonly ComparedRender[], unchangedCount = 0): Comparison => ({ batch, renders, unchangedCount });

const approved = { decision: "approved", actor: "ned", at: 1 } as const;

describe("a commit's status", () => {
  const waiting = comparison([render("a", "changed"), render("b", "changed"), render("c", "added"), render("d", "removed")], 5);

  /** A base that differs from the head in just these stories, and waits for the same ones itself. */
  const base = (...stories: string[]) => ({ branch: "main", comparison: comparison(stories.map((story) => render(story, "changed"))), approvals: waiting });

  it("counts what waits by its state, with no base", () => {
    expect(commitStatusOf(waiting)).toEqual({ state: "pending", description: "2 changed, 1 added, 1 removed, waiting for approval" });
  });

  it("is green when the branch only inherits what waits", () => {
    expect(commitStatusOf(waiting, base())).toEqual({ state: "success", description: "Changes nothing from main; main has 4 changes waiting for approval" });
    expect(commitStatusOf(comparison([render("a", "changed")]), base()).description).toBe("Changes nothing from main; main has 1 change waiting for approval");
  });

  it("doesn't say a branch changes nothing when what it changed is approved", () => {
    expect(commitStatusOf(waiting, base("e"))).toEqual({ state: "success", description: "Every change by this branch is approved; main has 4 changes waiting for approval" });
  });

  it("counts as the branch's own what its base has too, but doesn't wait for", () => {
    expect(commitStatusOf(waiting, { ...base(), approvals: comparison([render("a", "changed"), render("b", "changed", approved), render("d", "removed")]) })).toEqual({
      state: "pending",
      description: "1 changed, 1 added by this branch, and 2 inherited from main, waiting for approval",
    });
  });

  it("counts what the branch changed by its state, apart from what it inherited", () => {
    expect(commitStatusOf(waiting, base("a", "d", "unlisted"))).toEqual({ state: "pending", description: "1 changed, 1 removed by this branch, and 2 inherited from main, waiting for approval" });
  });

  it("leaves out inheriting when everything that waits is the branch's own", () => {
    expect(commitStatusOf(waiting, base("a", "b", "c", "d")).description).toBe("2 changed, 1 added, 1 removed by this branch, waiting for approval");
  });

  it("stays within GitHub's 140 characters, naming the default branch generically if its name is too long", () => {
    const { description } = commitStatusOf(waiting, { ...base("a"), branch: "x".repeat(120) });
    expect(description).toBe("1 changed by this branch, and 3 inherited from the default branch, waiting for approval");
    expect(description.length).toBeLessThanOrEqual(140);
  });

  it("needs a nonempty, unfiltered batch for green, even after every approval", () => {
    const partial = { ...batch, storyFilter: { patterns: ["a"], unmatched: [] } };
    expect(commitStatusOf({ ...comparison([], 1), batch: partial }, base())).toMatchObject({ state: "pending", description: expect.stringContaining("Filtered") });
    expect(commitStatusOf({ ...comparison([render("a", "failed")]), batch: partial }).state).toBe("failure");
    expect(commitStatusOf(comparison([])).state).toBe("pending");
    expect(commitStatusOf(comparison([render("gone", "removed", approved)])).state).toBe("pending");
  });

  it("keeps red and green as they are, whatever the base", () => {
    expect(commitStatusOf(comparison([render("a", "failed"), render("b", "changed", { ...approved, decision: "undone" })]), base())).toEqual({
      state: "failure",
      description: "1 story failed",
    });
    expect(commitStatusOf(comparison([render("a", "changed", approved)], 144), base("a"))).toEqual({ state: "success", description: "145 stories match what's approved" });
  });
});
