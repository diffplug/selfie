import { describe, expect, test } from "vitest";
import type { RawImage } from "selfie-store";
import { diffImages } from "../src/shared/differ/diff.ts";
import { boxOn, edgesOf, LIGHTS, linedRow, lineUp, paintLight, rowOn } from "../src/shared/lineup.ts";

type Color = readonly [number, number, number];
const WHITE: Color = [255, 255, 255];
const WIDTH = 400;

/** White, with each row that `rowAt` gives a number holding dark marks no other number's row has. */
function page(height: number, rowAt: (y: number) => number | null, draw: (set: (x: number, y: number, color: Color) => void) => void = () => undefined, width = WIDTH): RawImage {
  const pixels = new Uint8Array(width * height * 3).fill(255);
  const set = (x: number, y: number, color: Color) => pixels.set(color, (y * width + x) * 3);
  for (let y = 0; y < height; y++) {
    const row = rowAt(y);
    if (row === null) continue;
    for (let x = 100; x < width; x++) if (((row * 31 + x * 17) % 97) % 3 === 0) set(x, y, [(row * 7) % 200, 40, 60]);
  }
  draw(set);
  return { width, height, pixels };
}
const lined = (current: RawImage, golden: RawImage) => lineUp(current, golden, diffImages(current, golden), 12);
const litIn = (mask: Uint8Array) => mask.reduce((count, value) => count + (value === 0 ? 0 : 1), 0);

describe("lineUp", () => {
  const before = page(200, (y) => y);
  /** 30 rows that are in nothing else, from row 50. */
  const after = page(230, (y) => (y < 50 ? y : y < 80 ? 1000 + y : y - 30));

  test("opens a gap where rows came, and lights only them", () => {
    const { lineup, mask } = lined(after, before);
    expect(lineup).toMatchObject({ width: WIDTH, height: 230, shifted: true });
    expect(lineup.bands.filter(({ goldenRows, currentRows }) => goldenRows !== currentRows)).toMatchObject([{ y: 50, goldenY: 50, goldenRows: 0, currentY: 50, currentRows: 30 }]);
    expect(lineup.changes).toHaveLength(1);
    expect(lineup.changes[0]!.at).toMatchObject({ y: 50, height: 30 });
    expect(litIn(mask.subarray(0, 50 * WIDTH)) + litIn(mask.subarray(80 * WIDTH))).toBe(0);
  });

  test("opens one in the current image where rows went", () => {
    const { lineup } = lined(before, after);
    expect(lineup.height).toBe(230);
    expect(lineup.bands.filter(({ goldenRows, currentRows }) => goldenRows !== currentRows)).toMatchObject([{ goldenRows: 30, currentRows: 0 }]);
  });

  test("opens one at the end of a page that only grew by more of its last row", () => {
    const blank = page(200, (y) => (y < 150 ? y : null));
    const longer = page(230, (y) => (y < 150 ? y : null));
    for (const [current, golden] of [[longer, blank], [blank, longer]] as const) {
      const { lineup, mask } = lined(current, golden);
      expect(lineup).toMatchObject({ height: 230, shifted: true });
      expect(lineup.changes).toHaveLength(1);
      const [change] = lineup.changes;
      expect(change!.at.y + change!.at.height).toBeLessThanOrEqual(230);
      expect(LIGHTS).toContain(change!.color);
      expect(paintLight(lineup, mask, 1).pixels.some((value) => value > 0)).toBe(true);
    }
  });

  test("keeps a sidebar that stood still where it is, beside what shifted", () => {
    const sidebar = (set: (x: number, y: number, color: Color) => void) => {
      for (let y = 20; y < 120; y += 9) for (let x = 10; x < 80; x++) set(x, y, [9, 105, 218]);
    };
    const { lineup, mask } = lined(
      page(230, (y) => (y < 50 ? y : y < 80 ? 1000 + y : y - 30), sidebar),
      page(200, (y) => y, sidebar),
    );
    expect(lineup.bands.filter(({ x }) => x === 0)).toMatchObject([{ goldenRows: 200, currentRows: 200 }]);
    for (let y = 0; y < lineup.height; y++) expect(litIn(mask.subarray(y * WIDTH, y * WIDTH + 90))).toBe(0);
  });

  test("leaves images of one size with nothing shifted as they are, with the differ's own mask", () => {
    const current = page(200, (y) => y, (set) => set(30, 15, [200, 0, 0]));
    const diffed = diffImages(current, before);
    const { lineup, mask } = lineUp(current, before, diffed, 12);
    expect(mask).toBe(diffed.mask);
    expect(lineup).toMatchObject({ shifted: false, height: 200, changes: [{ at: { x: 30, y: 15, width: 1, height: 1 } }] });
  });

  test("lights what only the wider image has", () => {
    const { lineup, mask } = lined(page(100, () => null, undefined, 420), page(100, () => null));
    expect(lineup).toMatchObject({ width: 420, height: 100, shifted: false });
    expect(mask[50 * 420 + 410]).not.toBe(0);
    expect(mask[50 * 420 + 390]).toBe(0);
  });

  test("gives each change a color unlike what's there", () => {
    const filled = (color: Color, from: number) => (set: (x: number, y: number, color: Color) => void) => {
      for (let y = from; y < from + 30; y++) for (let x = 20; x < 90; x++) set(x, y, color);
    };
    const current = page(200, () => null, (set) => (filled([255, 0, 80], 10)(set), filled([0, 229, 255], 120)(set)));
    const { changes } = lined(current, page(200, () => null)).lineup;
    expect(changes).toHaveLength(2);
    for (const { color } of changes) expect(LIGHTS).toContain(color);
    expect(changes[0]!.color).not.toBe("#ff0050");
    expect(changes[1]!.color).not.toBe("#00e5ff");
  });
});

describe("between a lineup and its images", () => {
  const { lineup } = lined(
    page(230, (y) => (y < 50 ? y : y < 80 ? 1000 + y : y - 30)),
    page(200, (y) => y),
  );
  const [goldenSize, currentSize] = [{ width: WIDTH, height: 200 }, { width: WIDTH, height: 230 }];

  test("finds the row an image has at a lined-up one, and back", () => {
    for (const row of [0, 49, 50, 199]) expect(rowOn(lineup, "golden", 200, linedRow(lineup, "golden", 200, row))).toBe(row);
    expect(rowOn(lineup, "golden", 200, 100)).toBe(70);
    expect(rowOn(lineup, "current", 200, 100)).toBe(100);
    expect(rowOn(lineup, "golden", 200, 60)).toBe(50);
  });

  test("puts a box on each image, and nowhere on one where it's all gap", () => {
    expect(boxOn(lineup, "golden", { x: 110, y: 90, width: 20, height: 10 }, goldenSize)).toEqual({ x: 110, y: 60, width: 20, height: 10 });
    expect(boxOn(lineup, "current", { x: 110, y: 90, width: 20, height: 10 }, currentSize)).toEqual({ x: 110, y: 90, width: 20, height: 10 });
    expect(boxOn(lineup, "golden", { x: 110, y: 55, width: 20, height: 10 }, goldenSize)).toBeNull();
    expect(boxOn(lineup, "current", { x: 110, y: 55, width: 20, height: 10 }, currentSize)).toEqual({ x: 110, y: 55, width: 20, height: 10 });
    // To the bottom, which the last row mustn't fall short of.
    expect(boxOn(lineup, "golden", { x: 100, y: 220, width: 300, height: 10 }, goldenSize)).toEqual({ x: 100, y: 190, width: 300, height: 10 });
  });
});

describe("what's lit", () => {
  const current = page(200, () => null, (set) => (set(30, 15, [0, 0, 0]), set(31, 15, [0, 0, 0]), set(300, 150, [0, 0, 0])));
  const { lineup, mask } = lined(current, page(200, () => null));

  test("is every row and column that differs, and each page column's own", () => {
    expect(edgesOf(lineup, mask, 1)).toEqual({ rows: [[15, 16], [150, 151]], columns: [[[30, 32], [300, 301]]] });
    expect(edgesOf(lineup, mask, 2).columns).toEqual([[[30, 32]], [[300, 301]]]);
  });

  test("keeps a lone pixel however small it's drawn", () => {
    const { width, height, pixels } = paintLight(lineup, mask, 0.1);
    expect([width, height]).toEqual([40, 20]);
    expect(pixels[(15 * 40 + 30) * 4 + 3]).toBe(255);
    expect(pixels[(1 * 40 + 3) * 4 + 3]).toBe(255);
    expect(pixels.filter((_, at) => at % 4 === 3 && pixels[at] !== 0)).toHaveLength(2);
  });
});
