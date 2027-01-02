import { describe, expect, test } from "vitest";
import { ALL, cameraFor, GUTTER, PAD, scaleWords, settledAt } from "../src/client/looking.ts";

const ROOM = { width: 1200, height: 800 };

describe("cameraFor", () => {
  test("shows an image that fits at its actual size, in the middle", () => {
    expect(cameraFor({ width: 400, height: 300 }, ROOM, 1, ALL)).toEqual({ columns: 1, scale: 1, left: 400, top: 250 });
    expect(cameraFor({ width: 800, height: 600 }, ROOM, 0.5, ALL)).toEqual({ columns: 1, scale: 0.5, left: 400, top: 250 });
  });

  test("fits one that's a little too large, without folding it", () => {
    const { columns, scale } = cameraFor({ width: 1200, height: 900 }, ROOM, 1, ALL);
    expect(columns).toBe(1);
    expect(scale).toBeCloseTo((800 - 2 * PAD) / 900);
  });

  test("folds a long page, which shows it larger", () => {
    const { columns, scale, left } = cameraFor({ width: 400, height: 6000 }, ROOM, 1, ALL);
    expect(columns).toBeGreaterThan(1);
    expect(scale).toBeGreaterThan(((800 - 2 * PAD) / 6000) * 1.3);
    expect(left * 2 + (columns * (400 + GUTTER) - GUTTER) * scale).toBeCloseTo(1200, -1);
  });

  test("goes closer to actual size, to the full width of a long page, or past actual size from there", () => {
    const closer = { kind: "closer", x: 0, y: 0 } as const;
    expect(cameraFor({ width: 1200, height: 900 }, { width: 900, height: 850 }, 1, closer).scale).toBe(1);
    expect(cameraFor({ width: 2400, height: 9000 }, ROOM, 1, closer).scale).toBeCloseTo((1200 - 2 * PAD) / 2400);
    expect(cameraFor({ width: 400, height: 300 }, ROOM, 1, closer).scale).toBe(3);
  });

  test("never goes past an edge, so what's asked for and what's shown settle on the same place", () => {
    const size = { width: 1000, height: 5000 };
    const { scale, top } = cameraFor(size, ROOM, 1, { kind: "closer", x: 500, y: 99_999 });
    expect(top).toBe(800 - PAD - 5000 * scale);
    expect(settledAt(size, ROOM, scale, 500, 99_999)).toEqual({ kind: "closer", x: 500, y: 5000 - (400 - PAD) / scale });
  });
});

test("scaleWords says a page's own size plainly", () => {
  expect([1, 0.5, 3].map(scaleWords)).toEqual(["1:1", "50%", "3×"]);
});
