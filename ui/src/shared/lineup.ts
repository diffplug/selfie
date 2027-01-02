// Lining a pair up: a gap wherever one image has rows the other hasn't, so what only shifted is level in
// both, and what's left to light is what changed. For showing only. What a decision is on, and
// how many pixels differ, come from the differ on the images as they are. Which places changed, and how large they are, come from here.
import type { RawImage } from "selfie-store";
import type { BoundingBox, BoxPair, PixelDiff } from "./api.ts";
import { diffImages } from "./differ/diff.ts";
import { areaOf, groupHunks, hull } from "./hunks.ts";

export type Size = { readonly width: number; readonly height: number };

/** Rows of one band of columns that go together: `goldenRows` of the golden became `currentRows` of the current image, and one's 0 where it has a gap. */
export interface Band {
  readonly x: number;
  readonly width: number;
  /** Its top once everything's lined up. */
  readonly y: number;
  readonly goldenY: number;
  readonly goldenRows: number;
  readonly currentY: number;
  readonly currentRows: number;
}

/** Changes near enough to read as one. */
export interface LinedChange {
  /** Where it is once everything's lined up. */
  readonly at: BoundingBox;
  /** The color in `LIGHTS` least like what's there in either image, as `#rrggbb`. */
  readonly color: string;
}

export interface Lineup {
  readonly width: number;
  readonly height: number;
  /** Left to right, and each band top to bottom. */
  readonly bands: readonly Band[];
  /** Whether any rows came or went, so there are gaps to open. */
  readonly shifted: boolean;
  /** In reading order. */
  readonly changes: readonly LinedChange[];
  /** What's in both images in different places, in each one's own pixels, but for what the gaps already account for. */
  readonly moves: readonly BoxPair[];
}

/** A lineup, and a byte a pixel of it, 0 where both images are the same. */
export interface LinedUp {
  readonly lineup: Lineup;
  readonly mask: Uint8Array;
}

export type Side = "golden" | "current";
export const otherSide = (side: Side): Side => (side === "golden" ? "current" : "golden");
/** Bright, and far enough apart that one of them stands out from anything. */
export const LIGHTS = ["#ff0050", "#00e5ff", "#ffe600", "#39ff14", "#ff00e5", "#ff7a00", "#2a3cff", "#9500ff", "#ff2200", "#00ffa2"] as const;

export const topOn = (band: Band, side: Side) => (side === "golden" ? band.goldenY : band.currentY);
export const rowsOn = (band: Band, side: Side) => (side === "golden" ? band.goldenRows : band.currentRows);
/** How tall a band is once lined up, where only one side may have rows at all. */
export const linedRows = ({ goldenRows, currentRows }: Band) => Math.max(goldenRows, currentRows);

/** The bands a column is in, top to bottom, where past the right edge is the last ones. */
export const bandsAt = <Of extends Band>(bands: readonly Of[], x: number): readonly Of[] => {
  const here = bands.filter((band) => band.x <= x && x < band.x + band.width);
  return here.length > 0 ? here : bands.filter(({ x: left }) => left === bands.at(-1)?.x);
};

/** The band a place on an image is in. */
export const bandHolding = <Of extends Band>(bands: readonly Of[], side: Side, { x, y }: { readonly x: number; readonly y: number }): Of | undefined =>
  bands.find((each) => each.x <= x && x < each.x + each.width && topOn(each, side) <= y && y < topOn(each, side) + rowsOn(each, side));

/** The row of an image that's at a lined-up row, at a column. In a gap, where that image would carry on. */
export function rowOn({ bands }: Lineup, side: Side, x: number, y: number): number {
  const here = bandsAt(bands, x);
  const band = here.find((each) => y < each.y + linedRows(each)) ?? here.at(-1);
  return band === undefined ? y : topOn(band, side) + Math.min(rowsOn(band, side), y - band.y);
}

/** The lined-up row that a row of an image is at, at a column. */
export function linedRow({ bands }: Lineup, side: Side, x: number, row: number): number {
  const here = bandsAt(bands, x).filter((band) => rowsOn(band, side) > 0);
  const band = here.find((each) => row < topOn(each, side) + rowsOn(each, side)) ?? here.at(-1);
  return band === undefined ? row : band.y + row - topOn(band, side);
}

/** A lined-up box in an image's own pixels, or null where it's all in that image's gap. */
export function boxOn(lineup: Lineup, side: Side, { x, y, width, height }: BoundingBox, size: Size): BoundingBox | null {
  const middle = x + width / 2;
  const top = rowOn(lineup, side, middle, y);
  const bottom = Math.min(size.height, rowOn(lineup, side, middle, y + height - 1) + 1);
  const right = Math.min(size.width, x + width);
  const inGap = rowOn(lineup, side, middle, y + height) === top;
  return inGap || bottom <= top || right <= x ? null : { x, y: top, width: right - x, height: bottom - top };
}

/** A hunk narrower than this share of the image opens no gap, since one would shear what's beside it. */
const SHIFTING_SHARE = 0.6;
/** Fewer columns than this standing still at a side are a margin, not a sidebar. */
const STILL_COLUMNS = 60;

const samePixel = (p: RawImage, atP: number, q: RawImage, atQ: number) => p.pixels[atP] === q.pixels[atQ] && p.pixels[atP + 1] === q.pixels[atQ + 1] && p.pixels[atP + 2] === q.pixels[atQ + 2];

/** How many columns at each side are the same in both as they are, as a sidebar is beside what shifted. */
function stillColumns(golden: RawImage, current: RawImage): readonly [left: number, right: number] {
  if (golden.width !== current.width) return [0, 0];
  const { width } = golden;
  const rows = Math.min(golden.height, current.height);
  const taller = golden.height > current.height ? golden : current;
  const still = (x: number) => {
    for (let y = 0; y < rows; y++) if (!samePixel(golden, (y * width + x) * 3, current, (y * width + x) * 3)) return false;
    // What only the taller one has must be more of the same, or leaving it out would lose something.
    for (let y = rows; y < taller.height; y++) if (!samePixel(taller, (y * width + x) * 3, taller, ((rows - 1) * width + x) * 3)) return false;
    return true;
  };
  let [left, right] = [0, 0];
  while (left < width && still(left)) left++;
  while (right < width - left && still(width - 1 - right)) right++;
  // Every one of them, so the page only grew by more of its last row, which isn't beside anything.
  if (left === width) return [0, 0];
  return [left < STILL_COLUMNS ? 0 : left, right < STILL_COLUMNS ? 0 : right];
}

/**
 * How many of a region's rows line up from its top, where the rest line up from its bottom, so a gap goes where
 * rows really came or went and not at the end of whatever changed around them.
 */
function splitAt(golden: RawImage, current: RawImage, { x, width, goldenY, goldenRows, currentY, currentRows }: Omit<Band, "y">): number {
  const rows = Math.min(goldenRows, currentRows);
  const right = Math.min(x + width, golden.width, current.width);
  // Every third column says as well as all of them which rows are alike.
  const unlike = (goldenRow: number, currentRow: number) => {
    let count = 0;
    for (let column = x; column < right; column += 3) if (!samePixel(golden, (goldenRow * golden.width + column) * 3, current, (currentRow * current.width + column) * 3)) count++;
    return count;
  };
  const fromTop = (row: number) => unlike(goldenY + row, currentY + row);
  const fromBottom = (row: number) => unlike(goldenY + goldenRows - rows + row, currentY + currentRows - rows + row);
  let cost = 0;
  for (let row = 0; row < rows; row++) cost += fromBottom(row);
  let [least, split] = [cost, 0];
  for (let row = 0; row < rows; row++) {
    cost += fromTop(row) - fromBottom(row);
    if (cost < least) [least, split] = [cost, row + 1];
  }
  return split;
}

function bandsOf({ hunks }: PixelDiff, golden: RawImage, current: RawImage): readonly Band[] {
  const width = Math.max(golden.width, current.width);
  const shifting = hunks
    .filter((hunk) => hunk.golden.height !== hunk.current.height && Math.max(hunk.golden.width, hunk.current.width) >= width * SHIFTING_SHARE)
    .map((hunk) => ({ golden: hunk.golden, current: hunk.current, span: hull(hunk.golden, hunk.current) }))
    .sort((p, q) => p.current.y - q.current.y || p.golden.y - q.golden.y);
  const [stillLeft, stillRight] = shifting.length === 0 ? [0, 0] : stillColumns(golden, current);
  const cuts = [...new Set([0, width, stillLeft, width - stillRight, ...shifting.flatMap(({ span }) => [span.x, span.x + span.width])])].sort((p, q) => p - q);
  const bands: Band[] = [];
  for (let at = 0; at + 1 < cuts.length; at++) {
    const [x, right] = [cuts[at]!, cuts[at + 1]!];
    let [y, goldenY, currentY] = [0, 0, 0];
    const push = (goldenRows: number, currentRows: number) => {
      if (goldenRows === 0 && currentRows === 0) return;
      bands.push({ x, width: right - x, y, goldenY, goldenRows, currentY, currentRows });
      goldenY += goldenRows;
      currentY += currentRows;
      y += Math.max(goldenRows, currentRows);
    };
    if (right <= stillLeft || x >= width - stillRight) {
      const rows = Math.min(golden.height, current.height);
      push(rows, rows);
      continue;
    }
    for (const hunk of shifting) {
      if (hunk.span.x > x || hunk.span.x + hunk.span.width < right) continue;
      const same = Math.min(hunk.golden.y - goldenY, hunk.current.y - currentY);
      // One that starts above where the last one ended is part of it already.
      if (same < 0) continue;
      push(same, same);
      const [goldenRows, currentRows] = [hunk.golden.y + hunk.golden.height - goldenY, hunk.current.y + hunk.current.height - currentY];
      const rows = Math.min(goldenRows, currentRows);
      const split = splitAt(golden, current, { x, width: right - x, goldenY, goldenRows, currentY, currentRows });
      push(split, split);
      push(goldenRows - rows, currentRows - rows);
      push(rows - split, rows - split);
    }
    const rest = Math.min(golden.height - goldenY, current.height - currentY);
    push(rest, rest);
    push(golden.height - goldenY, current.height - currentY);
  }
  return bands;
}

/** What a gap holds to be diffed against, which hardly any image has. */
const GAP = [0xfe, 0x01, 0xfd] as const;

/** An image with its gaps open. */
function opened(image: RawImage, side: Side, bands: readonly Band[], width: number, height: number): RawImage {
  const pixels = new Uint8Array(width * height * 3);
  for (let at = 0; at < pixels.length; at += 3) {
    pixels[at] = GAP[0];
    pixels[at + 1] = GAP[1];
    pixels[at + 2] = GAP[2];
  }
  const copy = (x: number, columns: number, from: number, to: number) => {
    if (columns > 0) pixels.set(image.pixels.subarray((from * image.width + x) * 3, (from * image.width + x + columns) * 3), (to * width + x) * 3);
  };
  const ends = new Map<number, Band>();
  for (const band of bands) {
    const columns = Math.min(band.width, image.width - band.x);
    for (let row = 0; row < rowsOn(band, side); row++) copy(band.x, columns, topOn(band, side) + row, band.y + row);
    ends.set(band.x, band);
  }
  // A band that opened fewer gaps ends sooner, so its last row carries on down.
  for (const band of ends.values()) {
    for (let y = band.y + linedRows(band); y < height; y++) copy(band.x, Math.min(band.width, image.width - band.x), image.height - 1, y);
  }
  return { width, height, pixels };
}

/** About how many pixels say what color something is. */
const SAMPLES = 40_000;
/** Farther than this is far enough, so a little of an image that's alike counts for more than a lot that's very far off. */
const FAR = 220;

/** `#rrggbb` as its three channels. */
const channelsOf = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

function colorFor({ x, y, width, height }: BoundingBox, mask: Uint8Array, images: readonly RawImage[]): string {
  const wide = images[0]!.width;
  const colors = LIGHTS.map(channelsOf);
  const sums = LIGHTS.map(() => 0);
  const every = Math.max(1, Math.floor((width * height) / SAMPLES));
  for (let step = 0; step < width * height; step += every) {
    const at = (y + Math.floor(step / width)) * wide + x + (step % width);
    if (mask[at] === 0) continue;
    const there = images.map(({ pixels }) => [pixels[at * 3]!, pixels[at * 3 + 1]!, pixels[at * 3 + 2]!] as const).filter((color) => color.some((value, channel) => value !== GAP[channel]));
    colors.forEach(([red, green, blue], index) => (sums[index]! += Math.min(FAR, ...there.map((color) => Math.hypot(color[0] - red!, color[1] - green!, color[2] - blue!)))));
  }
  return LIGHTS[sums.indexOf(Math.max(...sums))]!;
}

/** Lines up a pair that's been diffed. `mergeDistance` is how near changes are to be one, as `groupHunks` has it. */
export function lineUp(current: RawImage, golden: RawImage, { diff, mask }: { readonly diff: PixelDiff; readonly mask: Uint8Array }, mergeDistance: number): LinedUp {
  const bands = bandsOf(diff, golden, current);
  const width = Math.max(golden.width, current.width);
  const height = bands.reduce((most, band) => Math.max(most, band.y + linedRows(band)), 0);
  const shifted = bands.some(({ goldenRows, currentRows }) => goldenRows !== currentRows);
  const asTheyAre = !shifted && golden.width === current.width;
  const pair = asTheyAre ? ([current, golden] as const) : ([opened(current, "current", bands, width, height), opened(golden, "golden", bands, width, height)] as const);
  // The differ again, on both with their gaps open, so what only shifted isn't lit at all.
  const lit = asTheyAre ? { diff, mask } : diffImages(...pair);
  const changes = groupHunks(lit.diff.hunks, mergeDistance).map((group) => {
    const at = hull(group.golden, group.current);
    return { at, color: colorFor(at, lit.mask, pair) };
  });
  const moves = diff.hunks
    .flatMap(({ moved }) => moved)
    .filter((move) => {
      const band = bandHolding(bands, "current", move.current);
      return move.golden.x !== move.current.x || band === undefined || move.current.y - move.golden.y !== band.currentY - band.goldenY;
    })
    .map(({ golden: from, current: to }) => ({ golden: from, current: to }));
  return { lineup: { width, height, bands, shifted, changes, moves }, mask: lit.mask };
}

/** The one that covers the most. */
export const largestOf = (changes: readonly LinedChange[]) => changes.reduce<LinedChange | null>((most, each) => (most === null || areaOf(each.at) > areaOf(most.at) ? each : most), null);

/** From one to just before another. */
type Run = readonly [from: number, to: number];

function runsOf(differs: Uint8Array): readonly Run[] {
  const runs: [number, number][] = [];
  differs.forEach((value, at) => {
    if (value === 0) return;
    const last = runs.at(-1);
    if (last?.[1] === at) last[1] = at + 1;
    else runs.push([at, at + 1]);
  });
  return runs;
}

/** Where anything differs along each axis, for a page folded into `columns` of an equal number of rows. */
export interface Edges {
  readonly rows: readonly Run[];
  /** For each of the page's columns, which columns of the image differ anywhere in its rows. */
  readonly columns: readonly (readonly Run[])[];
}

export function edgesOf({ width, height }: Lineup, mask: Uint8Array, columns: number): Edges {
  const per = Math.ceil(height / columns);
  const down = new Uint8Array(height);
  const across = Array.from({ length: columns }, () => new Uint8Array(width));
  for (let y = 0, at = 0; y < height; y++) {
    const column = across[Math.floor(y / per)]!;
    for (let x = 0; x < width; x++, at++) {
      if (mask[at] === 0) continue;
      down[y] = 1;
      column[x] = 1;
    }
  }
  return { rows: runsOf(down), columns: across.map(runsOf) };
}

/**
 * The mask as RGBA, each change in its own color and the rest clear, at `ratio` of its size, 1 or less. Shrinking keeps any pixel that
 * differs rather than averaging it away, so four of them still show when a whole page is fitted.
 */
export function paintLight({ width, height, changes }: Lineup, mask: Uint8Array, ratio: number): { readonly width: number; readonly height: number; readonly pixels: Uint8ClampedArray<ArrayBuffer> } {
  const [wide, high] = [Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio))];
  const pixels = new Uint8ClampedArray(wide * high * 4);
  // The smallest last, so one inside another keeps its own color.
  for (const { at, color } of [...changes].sort((p, q) => areaOf(q.at) - areaOf(p.at))) {
    const [red, green, blue] = channelsOf(color);
    for (let y = at.y; y < at.y + at.height; y++) {
      const row = Math.min(high - 1, Math.floor(y * ratio)) * wide;
      for (let x = at.x; x < at.x + at.width; x++) {
        if (mask[y * width + x] === 0) continue;
        const to = (row + Math.min(wide - 1, Math.floor(x * ratio))) * 4;
        pixels[to] = red!;
        pixels[to + 1] = green!;
        pixels[to + 2] = blue!;
        pixels[to + 3] = 255;
      }
    }
  }
  return { width: wide, height: high, pixels };
}

/** A box on an image, where it is once everything's lined up. */
export function linedBox(lineup: Lineup, side: Side, { x, y, width, height }: BoundingBox): BoundingBox {
  const middle = x + width / 2;
  const top = linedRow(lineup, side, middle, y);
  return { x, y: top, width, height: linedRow(lineup, side, middle, y + Math.max(1, height) - 1) + 1 - top };
}

/** Two images from their top left corners, for when nothing's known of how they differ. The same one twice is an image alone. */
export function asTheyAre(golden: Size, current: Size): Lineup {
  const [width, height, rows] = [Math.max(golden.width, current.width), Math.max(golden.height, current.height), Math.min(golden.height, current.height)];
  const whole = { x: 0, width };
  const bands: Band[] = [{ ...whole, y: 0, goldenY: 0, goldenRows: rows, currentY: 0, currentRows: rows }];
  if (height > rows) bands.push({ ...whole, y: rows, goldenY: rows, goldenRows: golden.height - rows, currentY: rows, currentRows: current.height - rows });
  return { width, height, bands, shifted: height > rows, changes: [], moves: [] };
}
