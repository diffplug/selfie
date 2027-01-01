import { createHash } from "node:crypto";
import type { RawImage } from "selfie-store";
import { describe, expect, test } from "vitest";
import type { ChangedHunk, PixelDiff, RenderRow } from "../src/shared/api.ts";
import {
  type Comparable,
  type Crosscut,
  acceptedCrosscuts,
  bundledCrosscuts,
  bundlesIn,
  canApply,
  cropOf,
  finishedBy,
  fitsWithin,
  hunkKeysOf,
  hunksAccepted,
  joinedScans,
  keysOf,
  MAX_FIT_AREA,
  offeredCrosscuts,
  patchGolden,
  type ScannedRow,
  stragglersOf,
} from "../src/shared/crosscuts.ts";

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

const hunk = (golden: ChangedHunk["golden"], current: ChangedHunk["current"], changedPixels = 1): ChangedHunk => ({ golden, current, kind: "changed", changedPixels, moved: [] });

const diffOf = (hunks: readonly ChangedHunk[], golden = { width: 100, height: 200 }, current = golden): PixelDiff => ({
  golden,
  current,
  hunks,
  changedPixels: hunks.reduce((sum, { changedPixels }) => sum + changedPixels, 0),
  movedPixels: 0,
  spacingPixels: 0,
  totalPixels: 20_000,
  boundingBox: null,
  firstChanged: null,
  maxChannelDelta: 9,
});

const scan = (story: string, keys: readonly (string | null)[], decision: RenderRow["decision"] = null): ScannedRow => ({
  row: { story, state: "changed", imageHash: `${story}-now`, goldenHash: `${story}-was`, failure: null, decision, goldenStorybookUrl: null, goldenViewport: null } as Comparable,
  diff: diffOf(keys.map((_, index) => hunk(box(0, index * 10, 4, 4), box(0, index * 10, 4, 4)))),
  keys,
});

const storiesOf = (examples: Crosscut["examples"]) => examples.map(({ story }) => story);

const approved = { decision: "approved", actor: "a", at: 1 } as const;
const undone = { decision: "undone", actor: "a", at: 1 } as const;

describe("canApply", () => {
  test("takes a hunk of one size anywhere, and one that changes height only across the whole image", () => {
    const diff = diffOf([]);
    expect(canApply(hunk(box(5, 5, 4, 4), box(5, 20, 4, 4)), diff)).toBe(true);
    expect(canApply(hunk(box(0, 5, 100, 4), box(0, 5, 100, 9)), diff)).toBe(true);
    expect(canApply(hunk(box(0, 5, 100, 15), box(0, 20, 100, 0)), diff)).toBe(true);
    expect(canApply(hunk(box(5, 5, 4, 4), box(5, 5, 4, 9)), diff)).toBe(false);
  });
});

describe("offeredCrosscuts", () => {
  test("offers only what enough stories share, most stories first", () => {
    const scans = [scan("a", ["x", "y"]), scan("b", ["x", "y"]), scan("c", ["x", "y"]), scan("d", ["x"]), scan("e", ["z"]), scan("f", ["z"]), scan("g", ["w"])];
    expect(offeredCrosscuts(scans, new Set()).map(({ key, examples }) => [key, storiesOf(examples)])).toEqual([
      ["x", ["a", "b", "c", "d"]],
      ["y", ["a", "b", "c"]],
      ["z", ["e", "f"]],
    ]);
  });

  test("counts a story once when it has a crosscut twice", () => {
    expect(offeredCrosscuts([scan("a", ["x", "x"])], new Set())).toEqual([]);
    expect(offeredCrosscuts([scan("a", ["x", "x"]), scan("b", ["x"])], new Set()).map(({ examples }) => storiesOf(examples))).toEqual([["a", "b"]]);
  });

  test("never counts an approved image, though it does one whose approval was undone, or offers what's accepted", () => {
    const scans = [scan("a", ["x"]), scan("c", ["x"], approved), scan("d", ["x"], undone)];
    expect(offeredCrosscuts(scans.slice(0, 2), new Set())).toEqual([]);
    expect(offeredCrosscuts(scans, new Set(["x"]))).toEqual([]);
    expect(offeredCrosscuts([...scans, scan("e", ["x"])], new Set()).map(({ examples }) => storiesOf(examples))).toEqual([["a", "d", "e"]]);
  });

  test("says where each story has it, which may be different in each", () => {
    const at = (story: string, y: number): ScannedRow => {
      const placed = scan(story, ["x"]);
      return { ...placed, diff: diffOf([hunk(box(0, y, 4, 4), box(0, y + 15, 4, 4))]) };
    };
    const [crosscut] = offeredCrosscuts([at("a", 10), at("b", 40), at("c", 70)], new Set());
    expect(crosscut?.examples.map(({ story, golden, current }) => [story, golden.hash, golden.boxes[0]?.y, current.hash, current.boxes[0]?.y])).toEqual([
      ["a", "a-was", 10, "a-now", 25],
      ["b", "b-was", 40, "b-now", 55],
      ["c", "c-was", 70, "c-now", 85],
    ]);
  });

  test("gives every place a story has it, and counts that story once", () => {
    const twice: ScannedRow = { ...scan("a", ["x", "x"]), diff: diffOf([hunk(box(0, 10, 4, 4), box(0, 10, 4, 4)), hunk(box(0, 90, 4, 4), box(0, 90, 4, 4))]) };
    const [crosscut] = offeredCrosscuts([twice, scan("b", ["x"]), scan("c", ["x"])], new Set());
    expect(crosscut?.examples[0]?.golden.boxes.map(({ y }) => y)).toEqual([10, 90]);
    expect(crosscut?.examples).toHaveLength(3);
  });

  test("never offers a hunk that can't be applied", () => {
    expect(offeredCrosscuts([scan("a", [null]), scan("b", [null]), scan("c", [null])], new Set())).toEqual([]);
  });
});

describe("bundledCrosscuts", () => {
  type Placed = readonly [key: string, x: number, y: number, width: number, height: number];
  const placed = (story: string, ...hunks: readonly Placed[]): ScannedRow => ({
    ...scan(story, hunks.map(([key]) => key)),
    diff: diffOf(hunks.map(([, x, y, width, height]) => hunk(box(x, y, width, height), box(x, y, width, height)))),
  });
  const bundled = (scans: readonly ScannedRow[], distance = 12) => bundledCrosscuts(offeredCrosscuts(scans, new Set()), bundlesIn(scans, distance));
  const keysIn = (crosscuts: readonly Crosscut[]) => crosscuts.map(({ keys }) => keys);

  /** A home button added to a toolbar: a hunk for the icon it replaced, and 12 pixels on, one for the address bar it pushed along. */
  const toolbar = (story: string, y = 39) => placed(story, ["bar", 744, y, 136, 30], ["icon", 719, y + 8, 13, 12]);

  test("makes one of two hunks that are in the same stories, near each other, the same way apart", () => {
    const [bundle, ...rest] = bundled([toolbar("a"), toolbar("b"), toolbar("c", 80)]);
    expect(rest).toEqual([]);
    expect(bundle).toMatchObject({ key: "bar", keys: ["bar", "icon"], kind: "changed" });
    expect(bundle?.examples.map(({ story, golden, current }) => [story, golden.boxes, current.boxes])).toEqual([
      ["a", [box(719, 39, 161, 30)], [box(719, 39, 161, 30)]],
      ["b", [box(719, 39, 161, 30)], [box(719, 39, 161, 30)]],
      ["c", [box(719, 80, 161, 30)], [box(719, 80, 161, 30)]],
    ]);
  });

  test("keeps them apart when a story has only one, or they're further apart", () => {
    expect(keysIn(bundled([toolbar("a"), toolbar("b"), placed("c", ["bar", 744, 39, 136, 30])]))).toEqual([["bar"], ["icon"]]);
    expect(keysIn(bundled([toolbar("a"), toolbar("b")], 11))).toEqual([["bar"], ["icon"]]);
  });

  test("keeps them apart when they're another way apart in one story, on either side", () => {
    const shifted = placed("b", ["bar", 744, 39, 136, 30], ["icon", 720, 47, 13, 12]);
    expect(keysIn(bundled([toolbar("a"), shifted]))).toEqual([["bar"], ["icon"]]);
    const { hunks } = toolbar("b").diff;
    const before: ScannedRow = { ...toolbar("b"), diff: diffOf([hunks[0]!, hunk(box(700, 47, 13, 12), hunks[1]!.current)]) };
    expect(keysIn(bundled([toolbar("a"), before]))).toEqual([["bar"], ["icon"]]);
  });

  test("counts a decided story, so what's offered as one is accepted as one, and approving an image splits nothing", () => {
    const decided = (scanned: ScannedRow): ScannedRow => ({ ...scanned, row: { ...scanned.row, decision: approved } });
    const only = decided(placed("c", ["bar", 744, 39, 136, 30]));
    expect(keysIn(bundled([toolbar("a"), toolbar("b"), only]))).toEqual([["bar"], ["icon"]]);
    const scans = [toolbar("a"), toolbar("b"), decided(toolbar("c"))];
    expect(keysIn(bundled(scans))).toEqual([["bar", "icon"]]);
    expect(keysIn(bundledCrosscuts(acceptedCrosscuts(scans, new Set(["bar", "icon"])), bundlesIn(scans, 12)))).toEqual([["bar", "icon"]]);
  });

  test("joins a chain of them, whichever order they come in", () => {
    const chain = (story: string) => placed(story, ["left", 0, 0, 30, 4], ["right", 54, 0, 30, 4], ["middle", 40, 0, 4, 4]);
    expect(keysIn(bundled([chain("a"), chain("b")]))).toEqual([["left", "right", "middle"]]);
  });

  test("gives every place, and only bundles two that are in as many", () => {
    const twice = (story: string) => placed(story, ["x", 0, 0, 4, 4], ["y", 8, 0, 4, 4], ["x", 0, 90, 4, 4], ["y", 8, 90, 4, 4]);
    const [bundle] = bundled([twice("a"), twice("b")]);
    expect(bundle?.examples[0]?.current.boxes).toEqual([box(0, 0, 12, 4), box(0, 90, 12, 4)]);
    const more = (story: string) => placed(story, ["x", 0, 0, 4, 4], ["y", 8, 0, 4, 4], ["x", 0, 90, 4, 4]);
    expect(keysIn(bundled([more("a"), more("b")]))).toEqual([["x"], ["y"]]);
  });

  test("says a story only fits when any part of it does, and lists it last", () => {
    const scans = [{ ...toolbar("a"), near: [false, true] }, toolbar("b")];
    expect(bundled(scans)[0]?.examples.map(({ story, near }) => [story, near])).toEqual([
      ["b", false],
      ["a", true],
    ]);
  });
});

test("acceptedCrosscuts lists every story, whatever's been decided since", () => {
  const scans = [scan("a", ["x"], approved), scan("b", ["x"]), scan("c", ["y"])];
  expect(acceptedCrosscuts(scans, new Set(["x"])).map(({ examples }) => storiesOf(examples))).toEqual([["a", "b"]]);
});

describe("finishedBy", () => {
  test("is only the undecided images with nothing left", () => {
    const scans = [scan("a", ["x"]), scan("b", ["x", "y"]), scan("c", ["x", null]), scan("d", ["x"], undone), scan("e", ["x"], approved)];
    expect(finishedBy(scans, new Set(["x"])).map(({ story }) => story)).toEqual(["a", "d"]);
    expect(finishedBy(scans, new Set(["x", "y"])).map(({ story }) => story)).toEqual(["a", "b", "d"]);
  });
});

test("hunksAccepted says which of a story's hunks", () => {
  expect(hunksAccepted(["x", null, "y", "x"], new Set(["x"]))).toEqual([0, 3]);
});

test("a key nothing has, as one kept from before keys were RGB, accepts nothing and keeps nothing from being offered", () => {
  const scans = [scan("a", ["x"]), scan("b", ["x"]), scan("c", ["x"])];
  const stale = new Set(["4x4>4x4:" + "ab".repeat(32) + ":" + "cd".repeat(32)]);
  expect(offeredCrosscuts(scans, stale).map(({ key }) => key)).toEqual(["x"]);
  expect(acceptedCrosscuts(scans, stale)).toEqual([]);
  expect(finishedBy(scans, stale)).toEqual([]);
  expect(hunksAccepted(["x"], stale)).toEqual([]);
});

describe("hunkKeysOf", () => {
  /** Each pixel's channels from where it is, so every crop is its own. */
  const image = (width: number, height: number): RawImage => ({ width, height, pixels: Uint8Array.from({ length: width * height * 3 }, (_, at) => (at * 7 + Math.floor(at / (width * 3))) & 255) });

  test("is the sizes, then the SHA-256 of each side's RGB, golden first", async () => {
    const golden = image(10, 8);
    const current = image(10, 9);
    const diff = diffOf([hunk(box(2, 3, 2, 1), box(5, 4, 2, 1))], golden, current);
    const crop = ({ pixels }: RawImage, at: number) => createHash("sha256").update(pixels.subarray(at, at + 6)).digest("hex");
    expect(await hunkKeysOf(diff, current, golden)).toEqual([`2x1>2x1:${crop(golden, (3 * 10 + 2) * 3)}:${crop(current, (4 * 10 + 5) * 3)}`]);
  });

  test("crops a box row by row", () => {
    const { pixels } = image(10, 8);
    expect([...cropOf({ width: 10, height: 8, pixels }, box(1, 2, 2, 2))]).toEqual([...pixels.subarray(63, 69), ...pixels.subarray(93, 99)]);
  });

  test("leaves an empty side's digest empty, and a hunk that can't be applied without a key", async () => {
    const golden = image(10, 8);
    const current = image(10, 6);
    const keys = await hunkKeysOf(diffOf([hunk(box(0, 2, 10, 2), box(0, 2, 10, 0)), hunk(box(1, 5, 2, 2), box(1, 3, 2, 3))], golden, current), current, golden);
    expect(keys[0]).toMatch(/^10x2>10x0:[0-9a-f]{64}:$/);
    expect(keys[1]).toBeNull();
  });
});

describe("growing a crosscut", () => {
  /** One hunk of this size in each story. */
  const sized = (story: string, key: string, width = 4, height = 4, decision: RenderRow["decision"] = null): ScannedRow => ({
    ...scan(story, [key], decision),
    diff: diffOf([hunk(box(0, 0, width, height), box(0, 0, width, height))]),
  });
  const stragglersAndCrosscuts = (stragglers: ReturnType<typeof stragglersOf>) => stragglers.map(({ key, crosscuts }) => [key, crosscuts.map(({ key }) => key)]);

  test("a straggler is a key too few stories have, with each crosscut of its size, most stories first", () => {
    const scans = [
      ...["a", "b", "c", "d"].map((story) => sized(story, "x")),
      ...["e", "f", "g"].map((story) => sized(story, "y")),
      sized("h", "x2"),
      sized("j", "wide", 9, 4),
      ...["k", "l", "m"].map((story) => sized(story, "other", 9, 9)),
    ];
    expect(stragglersAndCrosscuts(stragglersOf(scans))).toEqual([["x2", ["x", "y"]]]);
  });

  test("counts a decided story toward a crosscut, so what's joined doesn't change once it's approved", () => {
    const scans = [sized("a", "x", 4, 4, approved), sized("b", "x"), sized("c", "x", 4, 4, undone), sized("d", "x2")];
    expect(stragglersAndCrosscuts(stragglersOf(scans))).toEqual([["x2", ["x"]]]);
  });

  test("never fits a hunk too large to hold its pixels", () => {
    const side = Math.ceil(Math.sqrt(MAX_FIT_AREA / 2)) + 1;
    const scans = [...["a", "b", "c"].map((story) => sized(story, "x", side, side)), sized("d", "x2", side, side)];
    expect(stragglersOf(scans)).toEqual([]);
  });

  test("fits within a level in every channel, and no further", () => {
    expect(fitsWithin([10, 200, 0], [11, 199, 1])).toBe(true);
    expect(fitsWithin([10, 200, 0], [12, 200, 0])).toBe(false);
    expect(fitsWithin([10, 200], [10, 200, 0])).toBe(false);
    expect(fitsWithin([], [])).toBe(true);
  });

  test("a crosscut takes in what's joined it, which counts toward offering it, and says it only fits", () => {
    const scans = [sized("a", "x"), sized("b", "x2"), sized("d", "x3")];
    const joined = joinedScans(
      scans,
      new Map([
        ["x2", "x"],
        ["x3", "x"],
      ]),
    );
    expect(offeredCrosscuts(scans, new Set())).toEqual([]);
    const [crosscut, ...rest] = offeredCrosscuts(joined, new Set());
    expect(rest).toEqual([]);
    expect(crosscut?.key).toBe("x");
    expect(crosscut?.examples.map(({ story, near }) => [story, near])).toEqual([
      ["a", false],
      ["b", true],
      ["d", true],
    ]);
    expect(offeredCrosscuts(joined, new Set(["x"]))).toEqual([]);
    expect(acceptedCrosscuts(joined, new Set(["x"])).map(({ examples }) => storiesOf(examples))).toEqual([["a", "b", "d"]]);
  });

  test("leaves a story nothing joined as it was", () => {
    const untouched = sized("a", "x");
    expect(joinedScans([untouched], new Map([["y2", "y"]]))).toEqual([untouched]);
  });

  test("accepting a crosscut holds the keys of what's joined it, so it finishes and redraws them", () => {
    const joins = new Map([["x2", "x"]]);
    const joined = joinedScans([sized("a", "x"), sized("b", "x2"), scan("c", ["x2", "y"])], joins);
    const accepted = new Set(keysOf({ keys: ["x"] }, joins));
    expect(accepted).toEqual(new Set(["x", "x2"]));
    expect(keysOf({ keys: ["y"] }, joins)).toEqual(["y"]);
    expect(keysOf({ keys: ["y", "x"] }, joins)).toEqual(["y", "x", "x2"]);
    expect(finishedBy(joined, accepted).map(({ story }) => story)).toEqual(["a", "b"]);
    expect(hunksAccepted(["x2", "y"], accepted)).toEqual([0]);
  });
});

describe("patchGolden", () => {
  const header = hunk(box(0, 8, 100, 20), box(0, 8, 100, 35), 500);
  const narrow = hunk(box(40, 100, 4, 4), box(40, 115, 4, 4), 3);
  const gap = { ...hunk(box(0, 150, 100, 15), box(0, 165, 100, 0), 0), kind: "spacing" as const };
  const diff = diffOf([header, narrow, gap]);

  test("accepting nothing is the golden", () => {
    const { blits, golden, left } = patchGolden(diff, []);
    expect(golden).toEqual(diff.golden);
    expect(blits).toEqual([{ from: "golden", box: box(0, 0, 100, 200), toX: 0, toY: 0 }]);
    expect(left).toEqual(diff.hunks.map(({ current, golden }) => ({ current, golden })));
  });

  test("makes room for what grew, and moves what's left down with it", () => {
    const { blits, golden, left } = patchGolden(diff, [0]);
    expect(blits).toEqual([
      { from: "golden", box: box(0, 0, 100, 8), toX: 0, toY: 0 },
      { from: "current", box: box(0, 8, 100, 35), toX: 0, toY: 8 },
      { from: "golden", box: box(0, 28, 100, 172), toX: 0, toY: 43 },
    ]);
    expect(left.map(({ golden }) => golden)).toEqual([box(40, 115, 4, 4), box(0, 165, 100, 15)]);
    expect(left.map(({ current }) => current)).toEqual([narrow.current, gap.current]);
    expect(golden).toEqual({ width: 100, height: 215 });
  });

  test("puts a hunk of one size where the golden has it, as moved by what's above it", () => {
    const { blits } = patchGolden(diff, [0, 1]);
    expect(blits.at(-1)).toEqual({ from: "current", box: narrow.current, toX: 40, toY: 115 });
  });

  test("takes out what's gone", () => {
    const { blits, golden } = patchGolden(diff, [2]);
    expect(golden.height).toBe(185);
    expect(blits).toEqual([
      { from: "golden", box: box(0, 0, 100, 150), toX: 0, toY: 0 },
      { from: "golden", box: box(0, 165, 100, 35), toX: 0, toY: 150 },
    ]);
  });

  test("leaves nothing, at the current image's size, with every one accepted", () => {
    const { golden, left } = patchGolden(diff, [0, 1, 2]);
    expect(left).toEqual([]);
    expect(golden).toEqual(diff.current);
  });

  test("takes on the current image's width when a hunk is the whole of two widths", () => {
    const whole = diffOf([hunk(box(0, 0, 100, 200), box(0, 0, 80, 200))], { width: 100, height: 200 }, { width: 80, height: 200 });
    const { blits, golden } = patchGolden(whole, [0]);
    expect(golden).toEqual({ width: 80, height: 200 });
    expect(blits).toEqual([{ from: "current", box: box(0, 0, 80, 200), toX: 0, toY: 0 }]);
  });
});
