// A crosscut is one change repeated across stories: hunks whose two sides are the same size and hold the
// same pixels, wherever they sit, and then any other hunk of that size within a level of them. Accepting
// one redraws its hunks onto the golden, in the browser and nowhere else, so what's left to look at is
// smaller. Pure, so a test needs no browser.
import { isUndecided, sha256, toHex, type RawImage } from "selfie-store";
import type { BoundingBox, BoxPair, ChangedHunk, PixelDiff, RenderRow } from "./api.ts";
import { hull, isEmptyBox, mostOf, within } from "./hunks.ts";

/** The fewest stories a crosscut is offered in (`docs/specs/ui.rationale.md` → Why two stories). */
export const MIN_AFFECTED = 2;

/** How far each channel may be from a crosscut's own pixels and still be that change, as when the same page composites a level apart. */
export const FIT_TOLERANCE = 1;

/** The most pixels, both sides together, that a hunk can have to be fitted, so a crosscut's own pixels held to fit against stay at 1.5 MB. Larger ones group only exactly. */
export const MAX_FIT_AREA = 500_000;

/** A changed render with both its images, which is all a crosscut can be between. */
export type Comparable = RenderRow & { readonly imageHash: string; readonly goldenHash: string };
export const isComparable = (row: RenderRow): row is Comparable => row.state === "changed" && row.imageHash !== null && row.goldenHash !== null;

/** One story's hunks. A key says what a hunk's pixels are, or is null if it can't be redrawn on its own. */
export interface ScannedRow {
  readonly row: Comparable;
  readonly diff: PixelDiff;
  /** By hunk. */
  readonly keys: readonly (string | null)[];
  /** By hunk, whether its key is a crosscut it only fits (`joinedScans`). None, if left out. */
  readonly near?: readonly boolean[];
}

/** Where one side of a crosscut is, in one story's image: every place it has it, which accepting covers, in the order of its hunks. */
export interface CrosscutSide {
  readonly hash: string;
  readonly boxes: readonly BoundingBox[];
  /** The whole image's, to crop it. */
  readonly image: { readonly width: number; readonly height: number };
}

/** One story a crosscut is in. */
export interface CrosscutExample {
  readonly story: string;
  readonly golden: CrosscutSide;
  readonly current: CrosscutSide;
  /** Whether any of it only fits the crosscut's pixels, rather than being them exactly. */
  readonly near: boolean;
}

export interface Crosscut {
  /** Its own pixels' key, or the first of `keys` for a bundle, which is what it's told apart by. */
  readonly key: string;
  /** Each crosscut's key that accepting it holds: its own, or every one bundled in it (`bundlesIn`). */
  readonly keys: readonly string[];
  readonly kind: ChangedHunk["kind"];
  /** Each story once, in the order they're listed, but with those that are exactly its pixels first. */
  readonly examples: readonly CrosscutExample[];
}

export const sizeKey = ({ golden, current }: ChangedHunk) => `${golden.width}x${golden.height}>${current.width}x${current.height}`;

const sameSize = ({ golden, current }: ChangedHunk) => golden.width === current.width && golden.height === current.height;

/**
 * A hunk of one size stays in its place, and one that changes height has to move all that's below it,
 * which takes the image's whole width. A narrower one only balances out with others in its column.
 */
export const canApply = (hunk: ChangedHunk, { golden, current }: Pick<PixelDiff, "golden" | "current">) =>
  sameSize(hunk) || (hunk.golden.x === 0 && hunk.golden.width === golden.width && hunk.current.x === 0 && hunk.current.width === current.width);

/** What's in a box of an image, RGB row by row, which an empty one has none of. */
export function cropOf({ width, pixels }: RawImage, box: BoundingBox): Uint8Array<ArrayBuffer> {
  const crop = new Uint8Array(box.width * box.height * 3);
  for (let row = 0; row < box.height; row++) {
    const start = ((box.y + row) * width + box.x) * 3;
    crop.set(pixels.subarray(start, start + box.width * 3), row * box.width * 3);
  }
  return crop;
}

const digestOf = async (image: RawImage, box: BoundingBox) => (isEmptyBox(box) ? "" : toHex(await sha256(cropOf(image, box))));

/**
 * What each hunk holds: its sizes, then the SHA-256 of the golden's RGB in it and of the current
 * image's, or null for one that can't be redrawn on its own. Over the pixels the store hashes, so
 * Node and a browser give the same key for the same pair.
 */
export const hunkKeysOf = (diff: PixelDiff, current: RawImage, golden: RawImage): Promise<readonly (string | null)[]> =>
  Promise.all(diff.hunks.map(async (hunk) => (canApply(hunk, diff) ? `${sizeKey(hunk)}:${await digestOf(golden, hunk.golden)}:${await digestOf(current, hunk.current)}` : null)));

const areaOf = ({ width, height }: BoundingBox) => width * height;

const sideWith = (box: BoundingBox, hash: string, image: CrosscutSide["image"], known: CrosscutSide | undefined): CrosscutSide => ({ hash, image, boxes: [...(known?.boxes ?? []), box] });

/**
 * Which crosscut each straggler joined, by its key. A hunk's key is that of its own pixels, so two hunks
 * a level apart have two, and only this says they're one change.
 */
export type Joins = ReadonlyMap<string, string>;

/** Where a key's pixels are, which is the same in every hunk that has it. */
export interface Sample {
  readonly key: string;
  readonly row: Comparable;
  readonly index: number;
}

/** A key too few stories have to be a crosscut, and the crosscuts of its size it might fit, in the order to try them. */
export interface Straggler extends Sample {
  readonly crosscuts: readonly Sample[];
}

interface Ranked {
  readonly key: string;
  readonly stories: number;
  readonly area: number;
}

/** Most stories first, and then the largest, so the order never depends on the list's. */
const mostStoriesFirst = (p: Ranked, q: Ranked) => q.stories - p.stories || q.area - p.area || (p.key < q.key ? -1 : 1);

/**
 * Each key too few stories have, with the keys enough do that it could join. Growing a crosscut only
 * ever adds these to it, and never joins two crosscuts, so it costs a comparison for each, and only
 * against the few crosscuts of its size, and only for a hunk up to `MAX_FIT_AREA`. Every story counts
 * here, whatever's decided, so what a hunk joins doesn't change when an image is approved.
 */
export function stragglersOf(scans: readonly ScannedRow[]): readonly Straggler[] {
  const found = new Map<string, Sample & { readonly size: string; readonly area: number; readonly stories: Set<string> }>();
  for (const { row, diff, keys } of scans) {
    keys.forEach((key, index) => {
      if (key === null) return;
      const hunk = diff.hunks[index]!;
      const known = found.get(key) ?? found.set(key, { key, row, index, size: sizeKey(hunk), area: areaOf(hunk.golden) + areaOf(hunk.current), stories: new Set() }).get(key)!;
      known.stories.add(row.story);
    });
  }
  const ranked = [...found.values()].map(({ stories, ...rest }) => ({ ...rest, stories: stories.size }));
  const crosscutsBySize = new Map<string, Sample[]>();
  for (const { key, row, index, size } of ranked.filter(({ stories }) => stories >= MIN_AFFECTED).sort(mostStoriesFirst)) {
    (crosscutsBySize.get(size) ?? crosscutsBySize.set(size, []).get(size)!).push({ key, row, index });
  }
  return ranked.flatMap(({ key, row, index, size, area, stories }) => {
    const crosscuts = stories >= MIN_AFFECTED || area > MAX_FIT_AREA ? undefined : crosscutsBySize.get(size);
    return crosscuts === undefined ? [] : [{ key, row, index, crosscuts }];
  });
}

/** Whether two crops are the same change: one size, and no channel further apart than `FIT_TOLERANCE`. Stops at the first that is. */
export function fitsWithin(sample: ArrayLike<number>, other: ArrayLike<number>): boolean {
  if (sample.length !== other.length) return false;
  for (let at = 0; at < sample.length; at++) if (Math.abs(sample[at]! - other[at]!) > FIT_TOLERANCE) return false;
  return true;
}

/** The scans with each straggler's key taken as the crosscut it joined, and marked as only fitting it, so everything else here groups by crosscut. */
export const joinedScans = (scans: readonly ScannedRow[], joins: Joins): readonly ScannedRow[] =>
  joins.size === 0
    ? scans
    : scans.map((scan) =>
        scan.keys.some((key) => key !== null && joins.has(key))
          ? { ...scan, keys: scan.keys.map((key) => (key === null ? null : (joins.get(key) ?? key))), near: scan.keys.map((key) => key !== null && joins.has(key)) }
          : scan,
      );

/** Every key accepting a crosscut holds: its own, and each that joined one of those, so a story's page redraws them all wherever it's opened. */
export const keysOf = ({ keys }: Pick<Crosscut, "keys">, joins: Joins): readonly string[] => [...keys, ...[...joins].flatMap(([own, crosscut]) => (keys.includes(crosscut) ? [own] : []))];

const exactFirst = (p: CrosscutExample, q: CrosscutExample) => Number(p.near) - Number(q.near);

const rankOf = ({ key, examples }: Crosscut): Ranked => ({ key, stories: examples.length, area: areaOf(examples[0]!.golden.boxes[0]!) + areaOf(examples[0]!.current.boxes[0]!) });
const byRank = (p: Crosscut, q: Crosscut) => mostStoriesFirst(rankOf(p), rankOf(q));

function crosscutsIn(scans: readonly ScannedRow[], wanted: (key: string) => boolean): Crosscut[] {
  const found = new Map<string, { readonly kind: Crosscut["kind"]; readonly examples: Map<string, CrosscutExample> }>();
  for (const { row, diff, keys, near } of scans) {
    keys.forEach((key, index) => {
      if (key === null || !wanted(key)) return;
      const hunk = diff.hunks[index]!;
      const { examples } = found.get(key) ?? found.set(key, { kind: hunk.kind, examples: new Map() }).get(key)!;
      const known = examples.get(row.story);
      examples.set(row.story, {
        story: row.story,
        golden: sideWith(hunk.golden, row.goldenHash, diff.golden, known?.golden),
        current: sideWith(hunk.current, row.imageHash, diff.current, known?.current),
        near: (known?.near ?? false) || (near?.[index] ?? false),
      });
    });
  }
  return [...found].map(([key, { kind, examples }]): Crosscut => ({ key, keys: [key], kind, examples: [...examples.values()].sort(exactFirst) })).sort(byRank);
}

/** Whether two crosscuts, by their examples in the same stories in the same order, are one change: close together, and the same way apart on both sides in every place. */
function goTogether(p: readonly CrosscutExample[], q: readonly CrosscutExample[], distance: number): boolean {
  // A crosscut's hunks are all one size, so two that are the same way apart everywhere are as close everywhere as in the first.
  if (!within(p[0]!.current.boxes[0]!, q[0]!.current.boxes[0]!, distance)) return false;
  if (p.some(({ current }, at) => current.boxes.length !== q[at]!.current.boxes.length)) return false;
  const apart = (from: CrosscutSide, to: CrosscutSide) => from.boxes.map(({ x, y }, place) => `${to.boxes[place]!.x - x},${to.boxes[place]!.y - y}`);
  const same = (side: "golden" | "current") => new Set(p.flatMap((example, at) => apart(example[side], q[at]![side]))).size === 1;
  return same("current") && same("golden");
}

/** Which bundle each key is in, by the key of one in it. A key that's left out is on its own. */
export type Bundles = ReadonlyMap<string, string>;

/**
 * Which crosscuts are really one change: in exactly the same stories, `distance` or less apart, and the same way
 * apart in every place. An icon added to a toolbar is two hunks when what it pushed along is far enough from it, and
 * nobody would accept one and not the other. Every story counts here, whatever's decided, so what's bundled doesn't
 * change when an image is approved.
 */
export function bundlesIn(scans: readonly ScannedRow[], distance: number): Bundles {
  const all = crosscutsIn(scans, () => true)
    .filter(({ examples }) => examples.length >= MIN_AFFECTED)
    .map(({ key, examples }) => ({ key, examples: examples.toSorted((p, q) => (p.story < q.story ? -1 : 1)) }));
  const found = new Map<string, string>();
  for (const sharing of Map.groupBy(all, ({ examples }) => JSON.stringify(examples.map(({ story }) => story))).values()) {
    let bundles: (typeof sharing)[] = [];
    for (const crosscut of sharing) {
      // It may be what links some that weren't together, so all of those become one.
      const linked = Map.groupBy(bundles, (bundle) => bundle.some(({ examples }) => goTogether(examples, crosscut.examples, distance)));
      bundles = [...(linked.get(false) ?? []), [...(linked.get(true) ?? []).flat(), crosscut]];
    }
    for (const bundle of bundles) for (const { key } of bundle) found.set(key, bundle[0]!.key);
  }
  return found;
}

function bundleOf(members: readonly Crosscut[]): Crosscut {
  const [first] = members;
  if (members.length === 1) return first!;
  const byStory = members.map(({ examples }) => new Map(examples.map((example) => [example.story, example])));
  const around = (sides: readonly CrosscutSide[]): CrosscutSide => ({ ...sides[0]!, boxes: sides[0]!.boxes.map((_, at) => sides.map(({ boxes }) => boxes[at]!).reduce(hull)) });
  const examples = first!.examples.map(({ story }): CrosscutExample => {
    const parts = byStory.map((examples) => examples.get(story)!);
    return { story, golden: around(parts.map(({ golden }) => golden)), current: around(parts.map(({ current }) => current)), near: parts.some(({ near }) => near) };
  });
  return { key: first!.key, keys: members.flatMap(({ keys }) => keys), kind: members.map(({ kind }) => kind).reduce(mostOf), examples: examples.sort(exactFirst) };
}

/** These crosscuts with each bundle as one, whose boxes are around all of its hunks. What's between them isn't part of it. */
export const bundledCrosscuts = (crosscuts: readonly Crosscut[], bundles: Bundles): readonly Crosscut[] =>
  [...Map.groupBy(crosscuts, ({ key }) => bundles.get(key) ?? key).values()].map(bundleOf).sort(byRank);

const undecidedScan = ({ row }: ScannedRow) => isUndecided(row);

/** What to offer: only undecided stories are affected, since an image with a decision has had its look. */
export const offeredCrosscuts = (scans: readonly ScannedRow[], accepted: ReadonlySet<string>): readonly Crosscut[] =>
  crosscutsIn(scans.filter(undecidedScan), (key) => !accepted.has(key)).filter(({ examples }) => examples.length >= MIN_AFFECTED);

export const acceptedCrosscuts = (scans: readonly ScannedRow[], accepted: ReadonlySet<string>): readonly Crosscut[] => crosscutsIn(scans, (key) => accepted.has(key));

/** The undecided stories with nothing left once these are accepted, which is what an approval is for. */
export const finishedBy = (scans: readonly ScannedRow[], accepted: ReadonlySet<string>): readonly RenderRow[] =>
  scans.filter((scan) => undecidedScan(scan) && scan.keys.length > 0 && scan.keys.every((key) => key !== null && accepted.has(key))).map(({ row }) => row);

/** The hunks of a story that these say to accept. */
export const hunksAccepted = (keys: readonly (string | null)[], accepted: ReadonlySet<string>): readonly number[] =>
  keys.flatMap((key, index) => (key !== null && accepted.has(key) ? [index] : []));

/** Pixels to copy from one image onto the patched golden, at their own size. */
export interface Blit {
  readonly from: "golden" | "current";
  readonly box: BoundingBox;
  readonly toX: number;
  readonly toY: number;
}

export interface GoldenPatch {
  /** In order, each over the last. */
  readonly blits: readonly Blit[];
  /** The patched golden's size. */
  readonly golden: { readonly width: number; readonly height: number };
  /** The hunks not redrawn, against the patched golden, which are everywhere it differs from the current image. */
  readonly left: readonly BoxPair[];
}

/**
 * The golden with these hunks redrawn from the current image. Everything outside a hunk matches, so what differs
 * afterward is exactly where the other hunks are, and accepting every one gives the current image itself. What each
 * of those is can change, since a move pairs blocks across hunks, so it takes `describeHunks` against the patched golden.
 */
export function patchGolden(diff: PixelDiff, accepted: readonly number[]): GoldenPatch {
  const taken = new Set(accepted);
  const hunks = diff.hunks.filter((_, index) => taken.has(index));
  const splices = hunks.filter((hunk) => !sameSize(hunk)).sort((p, q) => p.golden.y - q.golden.y);
  const width = splices.some(({ golden, current }) => golden.width !== current.width) ? diff.current.width : diff.golden.width;

  const blits: Blit[] = [];
  let from = 0;
  let to = 0;
  const copyGolden = (height: number) => {
    blits.push({ from: "golden", box: { x: 0, y: from, width: diff.golden.width, height }, toX: 0, toY: to });
    to += height;
  };
  for (const { golden, current } of splices) {
    copyGolden(golden.y - from);
    blits.push({ from: "current", box: current, toX: 0, toY: to });
    to += current.height;
    from = golden.y + golden.height;
  }
  copyGolden(diff.golden.height - from);

  // Where a row of the golden ends up, which only what's wholly above it can change.
  const moved = (y: number) => splices.reduce((sum, { golden, current }) => (golden.y + golden.height <= y ? sum + current.height - golden.height : sum), y);
  for (const hunk of hunks) {
    if (sameSize(hunk)) blits.push({ from: "current", box: hunk.current, toX: hunk.golden.x, toY: moved(hunk.golden.y) });
  }

  return {
    blits: blits.filter(({ box }) => !isEmptyBox(box)),
    golden: { width, height: to },
    left: diff.hunks.filter((_, index) => !taken.has(index)).map(({ current, golden }) => ({ current, golden: { ...golden, y: moved(golden.y) } })),
  };
}

/** The patched golden's pixels. */
export function redrawGolden(current: RawImage, golden: RawImage, { blits, golden: { width, height } }: GoldenPatch): RawImage {
  const pixels = new Uint8Array(width * height * 3);
  for (const { from, box, toX, toY } of blits) {
    const source = from === "golden" ? golden : current;
    for (let row = 0; row < box.height; row++) {
      const start = ((box.y + row) * source.width + box.x) * 3;
      pixels.set(source.pixels.subarray(start, start + box.width * 3), ((toY + row) * width + toX) * 3);
    }
  }
  return { width, height, pixels };
}
