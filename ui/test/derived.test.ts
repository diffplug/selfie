// A pair's record, as Node and a browser both make and read it. See docs/specs/system.md -> Diffs and grouping.
import { describe, expect, test } from "vitest";
import { DIFF_TAG, readRecord, recordOf, recordText } from "../src/shared/derived.ts";
import { diffImages } from "../src/shared/differ/diff.ts";

/** A gray image, with one pixel of another color if asked. */
const image = (width: number, height: number, spot?: { readonly x: number; readonly y: number }) => {
  const pixels = new Uint8Array(width * height * 3).fill(200);
  if (spot !== undefined) pixels.set([255, 0, 0], (spot.y * width + spot.x) * 3);
  return { width, height, pixels };
};

describe("a record", () => {
  test("is the differ's diff and its hunks' keys, and reads back as it was made", async () => {
    const [current, golden] = [image(8, 8, { x: 2, y: 3 }), image(8, 8)];
    const record = await recordOf(current, golden);
    expect(record).toEqual({ differ: 1, diff: diffImages(current, golden).diff, keys: [expect.stringMatching(/^1x1>1x1:[0-9a-f]{64}:[0-9a-f]{64}$/)] });
    expect(readRecord(recordText(record))).toEqual(record);
    expect(DIFF_TAG).toBe("diff-1");
  });

  test("takes the diff it's given rather than running the differ again", async () => {
    const [current, golden] = [image(8, 8, { x: 2, y: 3 }), image(8, 8)];
    const { diff } = diffImages(current, golden);
    expect((await recordOf(current, golden, diff)).diff).toBe(diff);
  });

  test("reads as null whatever this code doesn't understand", async () => {
    const record = await recordOf(image(8, 8, { x: 2, y: 3 }), image(8, 8));
    const as = (value: unknown) => readRecord(JSON.stringify(value));
    expect(readRecord("{ not JSON")).toBeNull();
    expect(as([record])).toBeNull();
    expect(as({ ...record, differ: 2 })).toBeNull();
    expect(as({ ...record, keys: [] })).toBeNull();
    expect(as({ ...record, keys: [7] })).toBeNull();
    expect(as({ ...record, diff: { ...record.diff, totalPixels: "64" } })).toBeNull();
    expect(as({ ...record, diff: { ...record.diff, hunks: [{ ...record.diff.hunks[0], kind: "shifted" }] } })).toBeNull();
    expect(as({ ...record, diff: { ...record.diff, hunks: [{ ...record.diff.hunks[0], current: { x: -1, y: 0, width: 1, height: 1 } }] } })).toBeNull();
    expect(as({ ...record, keys: [null] })).toEqual({ ...record, keys: [null] });
  });

  test("reads as null a hunk, or a move, that isn't within the images the record says it's of", async () => {
    const record = await recordOf(image(8, 8, { x: 2, y: 3 }), image(8, 6));
    const [hunk] = record.diff.hunks;
    const as = (changed: object) => readRecord(JSON.stringify({ ...record, diff: { ...record.diff, hunks: [{ ...hunk, ...changed }] } }));
    // Up to the edge is within.
    expect(as({ current: { x: 0, y: 8, width: 8, height: 0 }, golden: { x: 7, y: 0, width: 1, height: 6 } })).not.toBeNull();
    expect(as({ current: { x: 0, y: 7, width: 8, height: 2 } })).toBeNull();
    expect(as({ current: { x: 1, y: 0, width: 8, height: 1 } })).toBeNull();
    expect(as({ golden: { x: 0, y: 6, width: 1, height: 1 } })).toBeNull();
    expect(as({ moved: [{ current: { x: 0, y: 0, width: 1, height: 1 }, golden: { x: 0, y: 0, width: 9, height: 1 } }] })).toBeNull();
  });
});
