// What the page relies on: the differ's hunks account for everything, so redrawing them onto the
// golden leaves exactly the others, with no need to look for hunks again.
import type { RawImage } from "selfie-store";
import { canApply, patchGolden, redrawGolden } from "selfie-ui/crosscuts";
import { describe, expect, test } from "vitest";
import { describeHunks, diffImages } from "selfie-ui/differ";

const WIDTH = 120;

/** Every row its own, as with real text, so rows line up across images. */
function page(rows: readonly (readonly [number, number, number])[]): RawImage {
  const pixels = new Uint8Array(WIDTH * rows.length * 3);
  rows.forEach((row, y) => {
    for (let x = 0; x < WIDTH; x++) pixels.set([(row[0] + x * (y % 5)) & 255, row[1], row[2]], (y * WIDTH + x) * 3);
  });
  return { width: WIDTH, height: rows.length, pixels };
}

const rowsOf = (from: number, count: number) => Array.from({ length: count }, (_, at): readonly [number, number, number] => [(from + at) & 255, ((from + at) * 7) & 255, ((from + at) >> 8) & 255]);

const blank = (count: number) => Array.from({ length: count }, (): readonly [number, number, number] => [255, 255, 255]);

function redrawn(current: RawImage, golden: RawImage, accepted: readonly number[]) {
  const { diff } = diffImages(current, golden);
  const patch = patchGolden(diff, accepted);
  const image = redrawGolden(current, golden, patch);
  return { image, left: describeHunks(current, image, patch.left).diff };
}

/** Every combination of a diff's hunks, by index. */
const combinations = (count: number) => Array.from({ length: 1 << count }, (_, mask) => Array.from({ length: count }, (_, index) => index).filter((index) => (mask >> index) & 1));

/** A header that grows, a change further down, and a band below that closes up, as one real change did. */
const golden = page([...rowsOf(0, 8), ...rowsOf(1000, 20), ...rowsOf(100, 60), ...rowsOf(200, 4), ...rowsOf(300, 60), ...blank(15), ...rowsOf(400, 40)]);
const current = page([...rowsOf(0, 8), ...rowsOf(2000, 35), ...rowsOf(100, 60), ...rowsOf(600, 4), ...rowsOf(300, 60), ...rowsOf(400, 40)]);

function narrowed(image: RawImage): RawImage {
  const pixels = image.pixels.slice();
  for (let y = 30; y < 34; y++) for (let x = 40; x < 44; x++) pixels.set([1, 2, 3], (y * image.width + x) * 3);
  return { ...image, pixels };
}

describe("redrawing hunks onto the golden", () => {
  test("every hunk here can be applied, and there's more than one", () => {
    const { diff } = diffImages(current, golden);
    expect(diff.hunks.length).toBeGreaterThan(1);
    expect(diff.hunks.every((hunk) => canApply(hunk, diff))).toBe(true);
  });

  test("all of them give the current image, pixel for pixel", () => {
    const hunks = diffImages(current, golden).diff.hunks.map((_, index) => index);
    const { image, left } = redrawn(current, golden, hunks);
    expect(left.hunks).toEqual([]);
    expect({ width: image.width, height: image.height }).toEqual({ width: current.width, height: current.height });
    expect(Buffer.compare(image.pixels, current.pixels)).toBe(0);
  });

  test("any of them, in any combination, leave exactly the others, as comparing again finds them", () => {
    for (const accepted of combinations(diffImages(current, golden).diff.hunks.length)) {
      const { image, left } = redrawn(current, golden, accepted);
      expect(left).toEqual(diffImages(current, image).diff);
    }
  });

  test("half of a move across hunks, redrawn alone, leaves the other half a change", () => {
    // A button that moved sideways is two hunks, one that lost it and one that gained it.
    const button = (x: number) => {
      const image = { width: 200, height: 60, pixels: new Uint8Array(200 * 60 * 3).fill(255) };
      for (let y = 0; y < 20; y++) for (let across = 0; across < 30; across++) image.pixels.set([(across * 7 + y * 13) & 255, (across * 3) & 255, (y * 11) & 255], ((10 + y) * 200 + x + across) * 3);
      return image;
    };
    const [moved, from] = [button(150), button(10)];
    const { hunks } = diffImages(moved, from).diff;
    expect(hunks.map(({ kind, changedPixels }) => ({ kind, changedPixels }))).toEqual([
      { kind: "moved", changedPixels: 0 },
      { kind: "moved", changedPixels: 0 },
    ]);
    for (const accepted of combinations(hunks.length)) {
      const { image, left } = redrawn(moved, from, accepted);
      expect(left).toEqual(diffImages(moved, image).diff);
      if (accepted.length === 1) expect(left.hunks).toMatchObject([{ kind: "changed", changedPixels: 600, moved: [] }]);
    }
  });

  test("what's left that only took rows away is marked by its seam", () => {
    const before = page([...rowsOf(0, 40), ...rowsOf(500, 10), ...rowsOf(100, 30)]);
    const after = page([...rowsOf(0, 40), ...rowsOf(100, 30)]);
    after.pixels.set([1, 2, 3], (5 * WIDTH + 20) * 3);
    const { hunks } = diffImages(after, before).diff;
    const { left } = redrawn(after, before, [hunks.findIndex(({ current }) => current.height > 0)]);
    expect(left.boundingBox).toEqual({ x: 0, y: 40, width: WIDTH, height: 1 });
  });

  test("a narrow hunk of one size goes where the golden has it, below one that grew", () => {
    const changed = narrowed(current);
    const { hunks } = diffImages(changed, golden).diff;
    const { image } = redrawn(changed, golden, hunks.map((_, index) => index));
    expect(Buffer.compare(image.pixels, changed.pixels)).toBe(0);
  });

  test("a change in width replaces the whole image", () => {
    const wider = { width: 100, height: 4, pixels: new Uint8Array(100 * 4 * 3).fill(9) };
    const narrower = { width: 80, height: 4, pixels: new Uint8Array(80 * 4 * 3).fill(200) };
    const { image } = redrawn(narrower, wider, [0]);
    expect(Buffer.compare(image.pixels, narrower.pixels)).toBe(0);
    expect(image.width).toBe(80);
  });
});
