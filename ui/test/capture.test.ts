// Which of the browser's frames is of the element as it is: docs/specs/feedback.md -> Live notes.
import { expect, test } from "vitest";
import { isShapeOf } from "../src/client/capture.ts";

test("takes a frame of the element at whatever density the browser captures", () => {
  expect(isShapeOf({ width: 1968, height: 1122 }, { width: 787, height: 449 }, false)).toBe(true);
  expect(isShapeOf({ width: 1560, height: 1432 }, { width: 390, height: 358 }, false)).toBe(true);
});

test("waits out a frame from before the browser's own bar resized the page, but takes it over none", () => {
  expect(isShapeOf({ width: 2340, height: 960 }, { width: 1170, height: 464 }, false)).toBe(false);
  expect(isShapeOf({ width: 2340, height: 960 }, { width: 1170, height: 464 }, true)).toBe(true);
});

test("never takes a frame of something else, or an empty one", () => {
  expect(isShapeOf({ width: 2340, height: 1600 }, { width: 1170, height: 464 }, true)).toBe(false);
  expect(isShapeOf({ width: 0, height: 0 }, { width: 1170, height: 464 }, true)).toBe(false);
});
