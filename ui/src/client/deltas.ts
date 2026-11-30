// Finding deltas, and drawing what accepting them leaves. All of it happens here: which are accepted
// is this browser's, for this batch, and what reaches the server is only an approval of a whole image.
import { useEffect, useMemo, useState } from "react";
import { imageHashOf, mapConcurrently, type RawImage } from "selfie-store";
import type { BoundingBox, PixelDiff, RenderRow } from "../shared/api.ts";
import {
  acceptedDeltas,
  canApply,
  cropOf,
  finishedBy,
  fitsWithin,
  hunkKeysOf,
  hunksAccepted,
  isComparable,
  joinedScans,
  keysOf,
  offeredDeltas,
  patchGolden,
  repeatedSizes,
  sizeKey,
  stragglersOf,
  type Comparable,
  type Delta,
  type GoldenPatch,
  type Joins,
  type Sample,
  type ScannedRow,
} from "../shared/deltas.ts";
import { fade } from "../shared/diff-image.ts";
import { diffImageUrl, fetchDiff, fetchImage, imageUrl, mightPassLater } from "./api.ts";
import { useFetched } from "./hooks.ts";

/** Enough to go quickly, and few enough to leave room for whatever else the page is asking for. */
const AT_ONCE = 4;
/** Each holds two images, and this is plenty for what's on screen, what's next, and going back a little. */
const PATCHES_KEPT = 16;
/** How long to wait before each further try at what might pass later, after which it's given up on. */
const RETRY_AFTER_MS = [500, 2_000];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Does `work` to each item, a few at a time, trying again whatever might pass later, and gives back each it never
 * could, so nothing is left out without a word. Once `stopped`, it starts nothing more. `done` hears what share is through.
 */
export async function workThrough<Item>(
  items: readonly Item[],
  work: (item: Item) => Promise<unknown>,
  { stopped = () => false, done = () => undefined, wait = sleep }: { readonly stopped?: () => boolean; readonly done?: (share: number) => void; readonly wait?: (ms: number) => Promise<void> } = {},
): Promise<readonly Item[]> {
  const failed: Item[] = [];
  let through = 0;
  await mapConcurrently(items, AT_ONCE, async (item) => {
    for (let tries = 0; !stopped(); tries++) {
      try {
        await work(item);
        break;
      } catch (error) {
        if (tries === RETRY_AFTER_MS.length || !mightPassLater(error)) {
          failed.push(item);
          break;
        }
        await wait(RETRY_AFTER_MS[tries]!);
      }
    }
    if (!stopped()) done(++through / items.length);
  });
  return failed;
}

const pairOf = ({ imageHash, goldenHash }: Comparable) => `${imageHash}/${goldenHash}`;

/**
 * What's been worked out, by content, so it never changes. At most one of each is on its way, and
 * it's never called off, since whoever asks next wants the same answer.
 */
class Known<Value> {
  private readonly held = new Map<string, Value>();
  private readonly coming = new Map<string, Promise<Value>>();
  private readonly limit: number;
  private readonly dropped: (value: Value) => void;

  constructor(limit = Infinity, dropped: (value: Value) => void = () => undefined) {
    this.limit = limit;
    this.dropped = dropped;
  }

  /** Counts as using it, so what's on screen is never the oldest. */
  peek(id: string): Value | undefined {
    const value = this.held.get(id);
    if (value !== undefined) {
      this.held.delete(id);
      this.held.set(id, value);
    }
    return value;
  }

  private hold(id: string, value: Value): Value {
    this.held.set(id, value);
    if (this.held.size > this.limit) {
      const [oldest, old] = this.held.entries().next().value as [string, Value];
      this.held.delete(oldest);
      this.dropped(old);
    }
    return value;
  }

  of(id: string, work: () => Promise<Value>): Promise<Value> {
    const value = this.peek(id);
    if (value !== undefined) return Promise.resolve(value);
    const coming = this.coming.get(id) ?? work().then((done) => this.hold(id, done)).finally(() => this.coming.delete(id));
    this.coming.set(id, coming);
    return coming;
  }
}

export interface PatchedImages {
  readonly golden: string;
  readonly diff: string;
}

export interface PatchedGolden {
  readonly images: PatchedImages;
  /** What's left, against `images.golden`. */
  readonly diff: PixelDiff;
}

const knownDiffs = new Known<PixelDiff>();
const knownKeys = new Known<readonly (string | null)[]>();
const knownPatches = new Known<PatchedGolden>(PATCHES_KEPT, ({ images }) => {
  URL.revokeObjectURL(images.golden);
  URL.revokeObjectURL(images.diff);
});

async function decoded(url: string): Promise<ImageBitmap> {
  return createImageBitmap(await fetchImage(url), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
}

/** Rows read back from a canvas at once, so a tall image is never held twice over while it's read. Fewer cost WebKit more: at 256, a 2400×9898 image took 2.5 times as long. */
const STRIP_ROWS = 1024;

/**
 * An image's pixels as the store has them, RGB. A canvas can disagree with the store's decoder, as on a
 * WebP that holds alpha its header says it hasn't, or with noise a browser adds against fingerprinting,
 * so they're only these pixels if they hash to the image they were fetched by.
 */
async function pixelsOf(hash: string): Promise<RawImage> {
  const image = await decoded(imageUrl(hash));
  const { width, height } = image;
  const pixels = new Uint8Array(width * height * 3);
  try {
    const context = new OffscreenCanvas(width, Math.min(height, STRIP_ROWS)).getContext("2d", { willReadFrequently: true })!;
    context.globalCompositeOperation = "copy";
    for (let top = 0; top < height; top += STRIP_ROWS) {
      const rows = Math.min(height - top, STRIP_ROWS);
      context.drawImage(image, 0, top, width, rows, 0, 0, width, rows);
      const { data } = context.getImageData(0, 0, width, rows);
      for (let from = 0, to = top * width * 3; from < data.length; from += 4, to += 3) {
        pixels[to] = data[from]!;
        pixels[to + 1] = data[from + 1]!;
        pixels[to + 2] = data[from + 2]!;
      }
    }
  } finally {
    image.close();
  }
  const decodedAs = { width, height, pixels };
  if ((await imageHashOf(decodedAs)) !== hash) throw new Error(`This browser decodes image ${hash} as other pixels, so it can't be part of a delta.`);
  return decodedAs;
}

const withPixels = async <T>({ imageHash, goldenHash }: Comparable, work: (current: RawImage, golden: RawImage) => T | Promise<T>): Promise<T> => {
  const [current, golden] = await Promise.all([pixelsOf(imageHash), pixelsOf(goldenHash)]);
  return work(current, golden);
};

async function withImages<T>({ imageHash, goldenHash }: Comparable, work: (current: ImageBitmap, golden: ImageBitmap) => Promise<T>): Promise<T> {
  const [current, golden] = await Promise.all([decoded(imageUrl(imageHash)), decoded(imageUrl(goldenHash))]);
  try {
    return await work(current, golden);
  } finally {
    current.close();
    golden.close();
  }
}

function pixelsIn(image: ImageBitmap, { x, y, width, height }: BoundingBox): ImageData {
  const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, x, y, width, height, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

/** Always of these two images. A review's stats are by story, and a later approval can change what it's compared with, so they could be another pair's. */
const diffOf = (row: Comparable) => knownDiffs.of(pairOf(row), () => fetchDiff(row.imageHash, row.goldenHash));

const hunkKeys = (row: Comparable) =>
  knownKeys.of(pairOf(row), async () => {
    const diff = await diffOf(row);
    if (!diff.hunks.some((hunk) => canApply(hunk, diff))) return diff.hunks.map(() => null);
    return withPixels(row, (current, golden) => hunkKeysOf(diff, current, golden));
  });

interface Crops {
  readonly golden: Uint8Array;
  readonly current: Uint8Array;
}

/** Each story these are in, with those in it, so its images are decoded once for all of them. */
function byRow<Of extends Sample>(samples: readonly Of[]): readonly (readonly Of[])[] {
  const rows = new Map<string, Of[]>();
  for (const sample of samples) (rows.get(pairOf(sample.row)) ?? rows.set(pairOf(sample.row), []).get(pairOf(sample.row))!).push(sample);
  return [...rows.values()];
}

/** Both sides of each of these hunks, all of one story, from one decode of its images. */
async function cropsIn(samples: readonly Sample[]): Promise<readonly Crops[]> {
  const { row } = samples[0]!;
  const { hunks } = await diffOf(row);
  return withPixels(row, (current, golden) => samples.map(({ index }) => ({ golden: cropOf(golden, hunks[index]!.golden), current: cropOf(current, hunks[index]!.current) })));
}

/**
 * What growing deltas found for the pairs whose hunks are known (`scannedId`), kept so coming back to a batch's screen
 * doesn't decode them again, unless some of their images couldn't be. A pair whose diff never came is no reason to grow again.
 */
let grown: { readonly id: string; readonly joins: Joins; readonly whole: boolean } | null = null;
const NO_JOINS: Joins = new Map();

/** What each of a story's hunks holds, for saying which are accepted. */
export const deltaKeysOf = (row: RenderRow) => (isComparable(row) ? hunkKeys(row) : Promise.resolve([]));

/** The diff image with what's settled drawn as what didn't change, which the server's can't know. */
async function settledDiffImage({ imageHash, goldenHash }: Comparable, { settled }: GoldenPatch, current: ImageBitmap): Promise<Blob> {
  const image = await decoded(diffImageUrl(imageHash, goldenHash));
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  image.close();
  for (const box of settled) {
    const pixels = pixelsIn(current, box);
    for (let at = 0; at < pixels.data.length; at += 4) fade(pixels.data, pixels.data, at);
    context.putImageData(pixels, box.x, box.y);
  }
  return canvas.convertToBlob({ type: "image/png" });
}

const drawPatch = (row: Comparable, patch: GoldenPatch): Promise<PatchedImages> =>
  withImages(row, async (current, golden) => {
    const canvas = new OffscreenCanvas(patch.diff.golden.width, patch.diff.golden.height);
    const context = canvas.getContext("2d")!;
    context.imageSmoothingEnabled = false;
    for (const { from, box, toX, toY } of patch.blits) {
      context.drawImage(from === "golden" ? golden : current, box.x, box.y, box.width, box.height, toX, toY, box.width, box.height);
    }
    const [goldenBlob, diffBlob] = await Promise.all([canvas.convertToBlob({ type: "image/png" }), settledDiffImage(row, patch, current)]);
    return { golden: URL.createObjectURL(goldenBlob), diff: URL.createObjectURL(diffBlob) };
  });

const patchId = (row: Comparable, hunks: readonly number[]) => `${pairOf(row)}:${hunks.join()}`;

async function patchFor(row: Comparable, accepted: ReadonlySet<string>): Promise<PatchedGolden | null> {
  const [diff, keys] = await Promise.all([diffOf(row), hunkKeys(row)]);
  const hunks = hunksAccepted(keys, accepted);
  if (hunks.length === 0) return null;
  return knownPatches.of(patchId(row, hunks), async () => {
    const patch = patchGolden(diff, hunks);
    return { images: await drawPatch(row, patch), diff: patch.diff };
  });
}

/** Already drawn, so moving to a story that has been shown or got ready never shows what it looked like before. */
function patchKnown(row: Comparable, accepted: ReadonlySet<string>): PatchedGolden | null {
  const keys = knownKeys.peek(pairOf(row));
  return keys === undefined ? null : (knownPatches.peek(patchId(row, hunksAccepted(keys, accepted))) ?? null);
}

/** A story's golden with what's been accepted drawn onto it, or null with nothing to draw, or until it's drawn. */
export function usePatchedGolden(row: RenderRow | null, accepted: ReadonlySet<string>): PatchedGolden | null {
  const comparable = row !== null && accepted.size > 0 && isComparable(row) ? row : null;
  const id = comparable === null ? null : `${pairOf(comparable)}:${[...accepted].sort().join()}`;
  const { data } = useFetched(id, () => patchFor(comparable!, accepted));
  return useMemo(() => data ?? (comparable === null ? null : patchKnown(comparable, accepted)), [data, id]);
}

/** Has the story after this one drawn before someone gets to it. */
export function prepareNext(row: RenderRow, accepted: ReadonlySet<string>): void {
  if (accepted.size > 0 && isComparable(row)) patchFor(row, accepted).catch(() => undefined);
}

export interface DeltaState {
  /** How far through looking for them, in percent, or null once that's done. */
  readonly progress: number | null;
  /** How many changed stories it couldn't look at, even trying again, so what it offers may not be all there is. */
  readonly missed: number;
  /** Looks again, at what it couldn't before. */
  readonly retry: () => void;
  /** Every key accepted, a delta's own and each that joined it (`keysOf`). */
  readonly accepted: ReadonlySet<string>;
  readonly offers: readonly Delta[];
  /** What's been accepted, whichever stories still have it to show. */
  readonly taken: readonly Delta[];
  /** The undecided stories that accepting this leaves nothing different in. */
  readonly finishes: (delta: Delta) => readonly RenderRow[];
  readonly accept: (delta: Delta) => void;
  readonly undo: (delta: Delta) => void;
}

const storageKey = (batchId: string) => `selfie:accepted-deltas:${batchId}`;

function readAccepted(batchId: string): ReadonlySet<string> {
  try {
    const held: unknown = JSON.parse(localStorage.getItem(storageKey(batchId)) ?? "[]");
    return new Set(Array.isArray(held) ? held.filter((key) => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

/** Which deltas are accepted on this batch, kept in this browser, and the same in all its tabs. */
function useAcceptedKeys(batchId: string) {
  const [accepted, setAccepted] = useState(() => readAccepted(batchId));
  useEffect(() => {
    const onStorage = ({ key }: StorageEvent) => {
      if (key === storageKey(batchId)) setAccepted(readAccepted(batchId));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [batchId]);
  const save = (next: ReadonlySet<string>) => {
    localStorage.setItem(storageKey(batchId), JSON.stringify([...next]));
    setAccepted(next);
  };
  return [accepted, save] as const;
}

const scansOf = (pairs: readonly Comparable[]) =>
  pairs.flatMap((row): ScannedRow[] => {
    const diff = knownDiffs.peek(pairOf(row));
    const keys = knownKeys.peek(pairOf(row));
    return diff === undefined || keys === undefined ? [] : [{ row, diff, keys }];
  });

const scannedId = (scans: readonly ScannedRow[]) => scans.map(({ row }) => pairOf(row)).join();

/**
 * Every changed story's hunks and what's in them. `looking` is whether to go on finding that, since
 * only the batch's own screen shows what it finds, and a story's images come first. What's found stays.
 */
export function useDeltas(batchId: string, rows: readonly RenderRow[] | undefined, looking: boolean): DeltaState {
  const [accepted, setAccepted] = useAcceptedKeys(batchId);
  // How many times it's finished looking, since what it found is in what's known.
  const [looked, setLooked] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const [missed, setMissed] = useState(0);
  const [tries, setTries] = useState(0);
  const pairs = useMemo(() => (rows ?? []).filter(isComparable), [rows]);
  const pairsId = useMemo(() => pairs.map(pairOf).join(), [pairs]);

  useEffect(() => {
    if (!looking || pairs.length === 0) {
      setProgress(null);
      return;
    }
    let stopped = false;
    const missedPairs = new Set<string>();
    /** One part of the way there, from one percent to another. A whole percent, so the page only draws again when that changes. What it never could do, it counts by story. */
    const part = async <Item>(items: readonly Item[], rowOf: (item: Item) => Comparable, work: (item: Item) => Promise<unknown>, from: number, to: number) => {
      const failed = await workThrough(items, work, { stopped: () => stopped, done: (share) => setProgress(from + Math.round(share * (to - from))) });
      for (const item of failed) missedPairs.add(pairOf(rowOf(item)));
    };
    const itself = (row: Comparable) => row;
    const firstRow = (samples: readonly Sample[]) => samples[0]!.row;
    void (async () => {
      setProgress(0);
      await part(pairs, itself, diffOf, 0, 50);
      const diffOfRow = (row: Comparable) => knownDiffs.peek(pairOf(row));
      const sizes = repeatedSizes(pairs.flatMap((row) => diffOfRow(row) ?? []));
      await part(pairs.filter((row) => diffOfRow(row)?.hunks.some((hunk) => sizes.has(sizeKey(hunk)))), itself, hunkKeys, 50, 90);
      if (stopped) return;
      const scanned = scansOf(pairs);
      if (grown?.id !== scannedId(scanned) || !grown.whole) {
        // Each straggler joins the first delta of its size it fits, tried against that delta's own pixels, held only for now.
        const missedBefore = missedPairs.size;
        const stragglers = stragglersOf(scanned);
        const deltas = [...new Map(stragglers.flatMap(({ deltas }) => deltas.map((delta) => [delta.key, delta] as const))).values()];
        const samples = new Map<string, Crops>();
        await part(byRow(deltas), firstRow, async (wanted) => (await cropsIn(wanted)).forEach((crops, at) => samples.set(wanted[at]!.key, crops)), 90, 95);
        const joins = new Map<string, string>();
        await part(
          byRow(stragglers),
          firstRow,
          async (wanted) =>
            (await cropsIn(wanted)).forEach(({ golden, current }, at) => {
              const { key, deltas } = wanted[at]!;
              const joined = deltas.find((delta) => {
                const sample = samples.get(delta.key);
                return sample !== undefined && fitsWithin(sample.golden, golden) && fitsWithin(sample.current, current);
              });
              if (joined !== undefined) joins.set(key, joined.key);
            }),
          95,
          100,
        );
        if (stopped) return;
        grown = { id: scannedId(scanned), joins, whole: missedPairs.size === missedBefore };
      }
      setLooked((times) => times + 1);
      // By story, since stories that look the same share a pair.
      setMissed(pairs.filter((row) => missedPairs.has(pairOf(row))).length);
      setProgress(null);
    })();
    return () => {
      stopped = true;
    };
  }, [looking, pairsId, tries]);

  const scanned = useMemo(() => scansOf(pairs), [pairs, looked]);
  const joins = useMemo(() => (grown?.id === scannedId(scanned) ? grown.joins : NO_JOINS), [scanned]);
  const scans = useMemo(() => joinedScans(scanned, joins), [scanned, joins]);
  const offers = useMemo(() => offeredDeltas(scans, accepted), [scans, accepted]);
  const taken = useMemo(() => acceptedDeltas(scans, accepted), [scans, accepted]);
  return {
    progress,
    missed,
    retry: () => setTries((times) => times + 1),
    accepted,
    offers,
    taken,
    finishes: ({ key }) => finishedBy(scans, new Set([...accepted, key])),
    accept: (delta) => setAccepted(new Set([...accepted, ...keysOf(delta, joins)])),
    undo: (delta) => {
      const keys = new Set(keysOf(delta, joins));
      setAccepted(new Set([...accepted].filter((key) => !keys.has(key))));
    },
  };
}
