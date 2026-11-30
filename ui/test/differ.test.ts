// The differ's own pieces. What it finds in a pair is tested in `cli/test/hunks.test.ts`,
// `explain.test.ts`, and `units.test.ts`, which paint the diff image from its mask.
import { describe, expect, test } from "vitest";
import { PAINTED, TINTED } from "../src/shared/diff-image.ts";
import { ContentIds, hashOf } from "../src/shared/differ/content.ts";
import { diffImages } from "../src/shared/differ/diff.ts";

describe("ContentIds", () => {
  test("gives rows whose hashes collide different numbers, and the same pixels the same one", () => {
    // Random rows of 8 bytes, which a 32-bit hash can't keep apart, until two share a hash: one in 2^32
    // pairs do, so about 80,000 rows in.
    const rows = 1_000_000;
    const image = { width: 3, height: rows, pixels: new Uint8Array(rows * 9) };
    const view = new DataView(image.pixels.buffer);
    const row = (y: number) => ({ x: 0, y, width: 3, height: 1 });
    const byHash = new Map<number, number>();
    let seed = 1;
    const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);
    let pair: [number, number] | null = null;
    for (let y = 0; y < rows && pair === null; y++) {
      view.setUint32(y * 9, next());
      view.setUint32(y * 9 + 4, next());
      const hash = hashOf(image, row(y));
      const earlier = byHash.get(hash);
      if (earlier === undefined) byHash.set(hash, y);
      else pair = [earlier, y];
    }
    expect(pair).not.toBeNull();
    const [first, second] = pair!;
    expect(image.pixels.subarray(first * 9, first * 9 + 9)).not.toEqual(image.pixels.subarray(second * 9, second * 9 + 9));
    const ids = new ContentIds();
    expect(ids.idOf(image, row(first))).not.toBe(ids.idOf(image, row(second)));

    const copy = { width: 3, height: 1, pixels: image.pixels.slice(second * 9, second * 9 + 9) };
    expect(ids.idOf(copy, row(0))).toBe(ids.idOf(image, row(second)));
  });

  test("tells boxes of the same pixels in a different shape apart", () => {
    const image = { width: 4, height: 4, pixels: new Uint8Array(48).fill(7) };
    const ids = new ContentIds();
    expect(ids.idOf(image, { x: 0, y: 0, width: 4, height: 1 })).not.toBe(ids.idOf(image, { x: 0, y: 0, width: 2, height: 2 }));
    expect(ids.idOf(image, { x: 0, y: 0, width: 2, height: 2 })).toBe(ids.idOf(image, { x: 2, y: 2, width: 2, height: 2 }));
  });
});

describe("diffImages", () => {
  const width = 400;
  const page = (draw: (pixels: Uint8Array) => void) => {
    const pixels = new Uint8Array(width * 40 * 3).fill(255);
    draw(pixels);
    return { width, height: 40, pixels };
  };
  const button = (at: number) => (pixels: Uint8Array) => {
    for (let y = 10; y < 30; y++) for (let x = at; x < at + 100; x++) pixels.set([9, 105, 218], (y * width + x) * 3);
  };

  test("masks a moved block as tinted both where it landed and where it left, and nothing else", () => {
    const { diff, mask } = diffImages(page(button(250)), page(button(10)));
    expect(diff.hunks.map(({ kind }) => kind)).toEqual(["moved", "moved"]);
    expect(mask[20 * width + 300]).toBe(TINTED);
    expect(mask[20 * width + 50]).toBe(TINTED);
    expect(mask[20 * width + 200]).toBe(0);
    expect(mask[5 * width + 300]).toBe(0);
  });

  test("masks a changed pixel as changed", () => {
    const { mask } = diffImages(page((pixels) => pixels.set([200, 0, 0], (15 * width + 30) * 3)), page(() => {}));
    expect([...mask.keys()].filter((at) => mask[at] !== 0)).toEqual([15 * width + 30]);
    expect(mask[15 * width + 30]).toBe(PAINTED.changed);
  });
});
