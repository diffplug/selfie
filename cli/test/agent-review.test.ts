// A CLI review and the decision that follows it, with real Git and stores.
import { access } from "node:fs/promises";
import { afterEach, beforeEach, expect, test } from "vitest";
import { encodePng } from "../src/png.ts";
import { BLUE, createHarness, GREEN, RED, solid, type Harness } from "./support.ts";

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.destroy(); });

async function approveCurrent() {
  const { json, code } = await h.cli("review");
  expect(code).toBe(1);
  expect((await h.cli("approve", json.batchId, "--all", "--review", json.reviewHash)).code).toBe(0);
  return json.batchId as string;
}

test("one repeated change and an extra pixel keep the outlier in full, with the same verdict", async () => {
  const stories = Array.from({ length: 32 }, (_, i) => ({ id: "story-" + i, width: 80, height: 40 }));
  h.stories = [...stories, { id: "gone" }];
  await approveCurrent();
  const outlier = solid(80, 40, RED);
  for (let y = 3; y < 6; y++) for (let x = 3; x < 7; x++) outlier.pixels.set(BLUE, (y * 80 + x) * 3);
  outlier.pixels.set(GREEN, (30 * 80 + 72) * 3);
  h.stories = [
    ...stories.slice(0, -1).map((story) => ({ ...story, patch: [3, 3, 4, 3, BLUE] as const })),
    { ...stories.at(-1)!, rawPng: await encodePng(outlier) },
    { id: "added" },
    { id: "broken", failed: "Boom" },
  ];
  const compact = await h.cli("review", "--compact");
  const full = await h.cli("review", compact.json.batchId);
  expect(compact.code).toBe(1);
  expect(full.code).toBe(compact.code);
  expect(compact.json).toMatchObject({
    format: "compact", schemaVersion: 1, counts: full.json.counts, reviewHash: full.json.reviewHash,
    blockerCount: 35, groupedStories: 31, failures: full.json.failures,
  });
  expect(compact.json.groups).toHaveLength(1);
  const [group] = compact.json.groups;
  expect(group.stories).toEqual(stories.map(({ id }) => id).sort());
  expect(group.example).toMatchObject({ story: "story-0", currentBoxes: [{ x: 3, y: 3, width: 4, height: 3 }] });
  await access(group.example.golden);
  await access(group.example.current);
  expect(compact.json.individualBlockers.map((row: any) => row.story).sort()).toEqual(["added", "broken", "gone", "story-31"]);
  expect(compact.json.individualDifferences).toEqual(full.json.differences.filter(({ story }: any) => ["added", "gone", "story-31"].includes(story)));
  expect(full.json.differences[0]).not.toHaveProperty("hunkKeys");
  expect(compact.json.next.join(" ")).not.toContain("--all");
  expect(JSON.stringify(compact.json).length).toBeLessThan(JSON.stringify(full.json).length / 4);
});

test("only grouped blockers still exit 1 and a given baseline cannot authorize approvals", async () => {
  h.stories = [{ id: "a" }, { id: "b" }];
  const base = await approveCurrent();
  h.stories = [{ id: "a", color: BLUE }, { id: "b", color: BLUE }];
  const { code, json } = await h.cli("review", "--compact");
  expect(code).toBe(1);
  expect(json).toMatchObject({ groupedStories: 2, individualBlockers: [], individualDifferences: [], blockerCount: 2 });
  const against = await h.cli("review", json.batchId, "--compact", "--baseline", base);
  expect(against.code).toBe(1);
  expect(against.json.reviewHash).toBeNull();
  expect(against.json.next.join(" ")).toContain("--baseline " + base);
  expect((await h.cli("approve", json.batchId, "--all", "--review", json.reviewHash)).code).toBe(0);
  expect((await h.cli("review", json.batchId, "--compact")).code).toBe(0);
});

test("a new reference cannot silently expand --all to a story absent from the review", async () => {
  h.stories = [{ id: "header" }, { id: "footer" }];
  await approveCurrent();
  h.stories = [{ id: "header" }, { id: "footer", color: BLUE }];
  const { json: seen } = await h.cli("review");
  expect(seen.differences.map(({ story }: any) => story)).toEqual(["footer"]);
  h.stories = [{ id: "header", color: GREEN }, { id: "footer" }];
  await approveCurrent();

  const stale = await h.cli("approve", seen.batchId, "--all");
  expect(stale.code).toBe(2);
  expect(stale.json.error.code).toBe("stale-decision");
  const { json: current } = await h.cli("review", seen.batchId);
  expect(current.counts.undecided).toBe(2);
  expect(current.reviewHash).not.toBe(seen.reviewHash);
  // A different agent has now refreshed the implicit guard. An explicit hash still pins the earlier look.
  expect((await h.cli("approve", seen.batchId, "--story", "*", "--review", seen.reviewHash)).code).toBe(2);
  expect((await h.cli("approve", seen.batchId, "--all", "--review", current.reviewHash)).json.decided).toHaveLength(2);
});

test("the review hash pins a batch, its golden even for a removal, and its decisions", async () => {
  h.stories = [{ id: "kept" }, { id: "removed" }];
  await approveCurrent();
  h.stories = [{ id: "kept", color: BLUE }];
  const { json } = await h.cli("review");
  const other = await h.cli("render");
  expect((await h.cli("approve", other.json.batchId, "--all", "--review", json.reviewHash)).code).toBe(2);
  h.stories = [{ id: "kept" }, { id: "removed", color: GREEN }];
  await approveCurrent();
  expect((await h.cli("approve", json.batchId, "--all")).code).toBe(2);
  const { json: latest } = await h.cli("review", json.batchId);
  expect(latest.next.join(" ")).toContain(`A decision changes the review hash, so run npx selfie.dev review ${json.batchId} again`);
  expect((await h.cli("approve", json.batchId, "--story", "removed", "--review", latest.reviewHash)).code).toBe(0);
  expect((await h.cli("unapprove", json.batchId, "--all", "--review", latest.reviewHash)).code).toBe(2);
  expect((await h.cli("approve", json.batchId, "--all")).code).toBe(0);
});

test("an unmatched pattern remains visible and blocking even when nothing differs", async () => {
  h.stories = [{ id: "included" }, { id: "outside" }];
  await approveCurrent();
  const { code, json } = await h.cli("review", "--compact", "--story", "included", "--story", "typo");
  expect(code).toBe(1);
  expect(json.individualBlockers).toEqual([{ story: null, reason: "pattern-unmatched", detail: "typo" }]);
  expect(json.individualDifferences).toEqual([]);
  expect((await h.cli("approve", json.batchId, "--story", "included", "--review", json.reviewHash)).code).toBe(0);
});
