import { expect, test } from "vitest";
import type { BatchView, ListedStory, RenderRow } from "../src/shared/api.ts";
import { approving, listWithApprovals, withApprovals } from "../src/client/approving.ts";

const row = (story: string, overrides: Partial<RenderRow> = {}) => ({ story, state: "changed", imageHash: "a".repeat(64), goldenHash: null, failure: null, decision: null, ...overrides }) as RenderRow;
const view = { batch: { id: "one" }, rows: [row("a"), row("b"), row("c", { state: "failed" })] } as unknown as BatchView;
const decisions = () => withApprovals(view).rows.map(({ decision }) => decision?.decision ?? null);

test("a story reads as approved while its approval is on its way, on its own batch only, and as it was after", () => {
  expect(withApprovals(view)).toBe(view);
  const answered = approving("one", "a");
  const elsewhere = approving("two", "b");
  const failed = approving("one", "c");
  expect(decisions()).toEqual(["approved", null, null]);
  const listed = (batchId: string, story: string) => ({ story, title: "", name: "", render: { ...row(story), batchId } }) as unknown as ListedStory;
  const list = [listed("one", "a"), listed("one", "b"), listed("two", "b"), { story: "d", title: "", name: "", render: null }];
  expect(listWithApprovals(list).map(({ render }) => render?.decision?.decision ?? null)).toEqual(["approved", null, "approved", null]);
  for (const done of [answered, elsewhere, failed]) done();
  expect(withApprovals(view)).toBe(view);
});

test("one approved twice reads as approved until both are answered", () => {
  const [first, second] = [approving("one", "a"), approving("one", "a")];
  first();
  expect(decisions()[0]).toBe("approved");
  second();
  expect(decisions()[0]).toBe(null);
});
