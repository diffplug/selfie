// What one differ makes of a pair of images, kept so that nobody works it out twice. The two images are
// the only source of truth, and a record is a cache of them: whoever finds one missing, or can't read
// it, computes it from the images, in Node or in a browser. Plain TypeScript with no Node or DOM, so
// both use this one definition. See docs/specs/system.md -> Diffs and grouping.
//
// A record is kept as the text it was made as, under a tag, by both image hashes: the blob
// `derived/<current>/<golden>/<tag>` in the local store, and the same under the project in R2. A
// server checks the hashes, the tag's shape, and its size, and never parses it.
import type { RawImage } from "selfie-store";
import type { BoundingBox, PixelDiff } from "./api.ts";
import { hunkKeysOf } from "./crosscuts.ts";
import { diffImages } from "./differ/diff.ts";

/**
 * What a `DiffRecord` is kept under: a name, and a version that changes whenever the same pair could
 * give a different record, whether from the differ, the keys, or this shape. A reader asks only for
 * the tag it knows, so an old one is never read, and can be deleted by prefix.
 */
export const DIFF_TAG = "diff-1";

/** What the differ makes of a pair, without the mask, which is never kept. */
export interface DiffRecord {
  readonly differ: 1;
  readonly diff: PixelDiff;
  /** By hunk, its key (`hunkKeysOf`), or null for a hunk that can't be redrawn alone. */
  readonly keys: readonly (string | null)[];
}

/**
 * The record of a pair, from both images decoded as the store decodes them. Pass the `diff` if the
 * differ already ran, as it does for a mask, so it doesn't run twice.
 */
export async function recordOf(current: RawImage, golden: RawImage, diff: PixelDiff = diffImages(current, golden).diff): Promise<DiffRecord> {
  return { differ: 1, diff, keys: await hunkKeysOf(diff, current, golden) };
}

/** As it's kept and sent. */
export const recordText = (record: DiffRecord): string => JSON.stringify(record);

type Fields = Record<string, unknown>;
type Size = PixelDiff["current"];
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isWhole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isSize = (value: unknown): value is Size => isObject(value) && isWhole(value.width) && isWhole(value.height);
const isPoint = (value: unknown): value is Fields => isObject(value) && isWhole(value.x) && isWhole(value.y);
const isBox = (value: unknown): value is BoundingBox => isSize(value) && isPoint(value);
const isBoxIn = (value: unknown, size: Size) => isBox(value) && value.x + value.width <= size.width && value.y + value.height <= size.height;
const KINDS: readonly unknown[] = ["changed", "moved", "spacing"];
/** Each hunk's boxes, and its moves', within the images, since redrawing a golden copies pixels by them. */
const isDiff = (value: unknown): value is PixelDiff => {
  if (!isObject(value) || !isSize(value.current) || !isSize(value.golden)) return false;
  const { current, golden } = value;
  const isBoxPair = (pair: unknown): pair is Fields => isObject(pair) && isBoxIn(pair.current, current) && isBoxIn(pair.golden, golden);
  const isHunk = (hunk: unknown) => isBoxPair(hunk) && KINDS.includes(hunk.kind) && isWhole(hunk.changedPixels) && Array.isArray(hunk.moved) && hunk.moved.every(isBoxPair);
  return (
    Array.isArray(value.hunks) &&
    value.hunks.every(isHunk) &&
    [value.changedPixels, value.movedPixels, value.spacingPixels, value.totalPixels, value.maxChannelDelta].every(isWhole) &&
    (value.boundingBox === null || isBox(value.boundingBox)) &&
    (value.firstChanged === null || isPoint(value.firstChanged))
  );
};

/**
 * A kept record, or null for anything this code doesn't understand, which the reader then computes
 * for itself. Hosted crosscuts recompute the record from both images before relying on its keys.
 */
export function readRecord(text: string): DiffRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(value) || value.differ !== 1 || !isDiff(value.diff) || !Array.isArray(value.keys)) return null;
  const { diff, keys } = value;
  if (keys.length !== diff.hunks.length || !keys.every((key) => key === null || typeof key === "string")) return null;
  return { differ: 1, diff, keys };
}
