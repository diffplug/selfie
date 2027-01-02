import { expect, test } from "vitest";
import type { BoundingBox, PixelDiff } from "../src/shared/api.ts";
import { asTheyAre, type Lineup } from "../src/shared/lineup.ts";
import { describeChange } from "../src/client/describeChange.ts";

const SIZE = { width: 900, height: 600 };
const at = (x: number, y: number, width: number, height: number): BoundingBox => ({ x, y, width, height });
const diffOf = (over: Partial<PixelDiff>): PixelDiff => {
  const box = at(0, 0, 1, 1);
  return { current: SIZE, golden: SIZE, changedPixels: 500, movedPixels: 0, spacingPixels: 0, totalPixels: 540_000, maxChannelDelta: 200, boundingBox: box, firstChanged: { x: 0, y: 0 }, hunks: [{ golden: box, current: box, kind: "changed", changedPixels: 1, moved: [] }], ...over };
};
const lineupOf = (...places: readonly BoundingBox[]): Lineup => ({ ...asTheyAre(SIZE, SIZE), changes: places.map((place) => ({ at: place, color: "#ff0050" })) });

test("says where one change is, and how large", () => {
  expect(describeChange(diffOf({}), lineupOf(at(800, 550, 20, 10)))).toEqual({ headline: "One place changed, at the bottom right", details: "It's 20×10.", stats: "500 pixels changed, 0.09%" });
});

test("counts several, and places the largest", () => {
  expect(describeChange(diffOf({}), lineupOf(at(0, 0, 10, 10), at(440, 290, 30, 30)))).toMatchObject({ headline: "2 places changed", details: "The largest is 30×30, in the middle." });
});

test("says when nothing was redrawn, and when what was can hardly be seen", () => {
  expect(describeChange(diffOf({ changedPixels: 0, movedPixels: 900 }), lineupOf(at(0, 0, 10, 10))).headline).toBe("Something moved, and nothing else changed");
  expect(describeChange(diffOf({ maxChannelDelta: 3 }), lineupOf(at(0, 0, 10, 10))).details).toContain("at most 3 of 255");
  expect(describeChange(diffOf({ changedPixels: 4 }), lineupOf(at(0, 0, 2, 2))).details).toContain("tiny");
});

test("says what size it became", () => {
  const golden = { width: 900, height: 500 };
  expect(describeChange(diffOf({ golden }), { ...asTheyAre(golden, SIZE), changes: [{ at: at(0, 500, 900, 100), color: "#ff0050" }] }).details).toContain("The image is 100px taller.");
});
