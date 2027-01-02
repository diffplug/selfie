import { describe, expect, test } from "vitest";
import type { BoundingBox } from "../src/shared/api.ts";
import { stepped } from "../src/client/selection.ts";
import { boxBetween } from "../src/client/useDrawnBox.ts";

describe("stepped", () => {
  test("starts from whichever end the step comes in at", () => {
    expect(stepped(null, 3, 1)).toBe(0);
    expect(stepped(null, 3, -1)).toBe(2);
  });

  test("wraps around both ways", () => {
    expect(stepped(2, 3, 1)).toBe(0);
    expect(stepped(0, 3, -1)).toBe(2);
    expect(stepped(1, 3, 1)).toBe(2);
  });

  test("has nowhere to go with no hunks", () => {
    expect(stepped(null, 0, 1)).toBeNull();
  });
});

const box = (x: number, y: number, width: number, height: number): BoundingBox => ({ x, y, width, height });

describe("boxBetween", () => {
  const size = { width: 100, height: 50 };
  test("goes either way, in whole pixels that cover what was drawn", () => {
    expect(boxBetween({ x: 10.5, y: 20.5 }, { x: 30.2, y: 40.2 }, size)).toEqual({ x: 10, y: 20, width: 21, height: 21 });
    expect(boxBetween({ x: 30.2, y: 40.2 }, { x: 10.5, y: 20.5 }, size)).toEqual({ x: 10, y: 20, width: 21, height: 21 });
  });

  test("stays inside the image, however far a drag goes", () => {
    expect(boxBetween({ x: -20, y: -20 }, { x: 500, y: 500 }, size)).toEqual({ x: 0, y: 0, width: 100, height: 50 });
  });
});
