// Finding crosscuts, and drawing what accepting them leaves. All of it happens here: which are accepted
// is this browser's, for this batch, and what reaches the server is only an approval of a whole image.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { mapConcurrently, type RawImage } from "selfie-store";
import { kept, useKept } from "./kept.ts";
import type { BoundingBox, PixelDiff, RenderRow } from "../shared/api.ts";
import {
  acceptedCrosscuts,
  cropOf,
  finishedBy,
  fitsWithin,
  hunksAccepted,
  isComparable,
  joinedScans,
  keysOf,
  offeredCrosscuts,
  patchGolden,
  stragglersOf,
  type Comparable,
  type Crosscut,
  type GoldenPatch,
  type Joins,
  type Sample,
  type ScannedRow,
} from "../shared/crosscuts.ts";
import { fetchImage, imageUrl, mightPassLater } from "./api.ts";
import { highlightOf, hurry } from "./differ.ts";
import { useFetched } from "./hooks.ts";
import { Known } from "./known.ts";
import { decoded, pixelsOf } from "./pixels.ts";
import { pairId, pairOfRow, records } from "./records.ts";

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

const pairOf = (row: Comparable) => pairId(pairOfRow(row));

export interface PatchedImages {
  readonly golden: string;
  readonly diff: string;
}

export interface PatchedGolden {
  readonly images: PatchedImages;
  /** What's left, against `images.golden`. */
  readonly diff: PixelDiff;
}

const knownPatches = new Known<PatchedGolden>(PATCHES_KEPT, ({ images }) => {
  URL.revokeObjectURL(images.golden);
  URL.revokeObjectURL(images.diff);
});

/** Decoded here only to fit a straggler, since a pair's record has its keys. */
const withPixels = async <T>({ imageHash, goldenHash }: Comparable, work: (current: RawImage, golden: RawImage) => T | Promise<T>): Promise<T> => {
  const [current, golden] = await Promise.all([pixelsOf(imageUrl(imageHash), imageHash, fetchImage), pixelsOf(imageUrl(goldenHash), goldenHash, fetchImage)]);
  return work(current, golden);
};

async function withImages<T>({ imageHash, goldenHash }: Comparable, work: (current: ImageBitmap, golden: ImageBitmap) => Promise<T>): Promise<T> {
  const [current, golden] = await Promise.all([decoded(imageUrl(imageHash), fetchImage), decoded(imageUrl(goldenHash), fetchImage)]);
  try {
    return await work(current, golden);
  } finally {
    current.close();
    golden.close();
  }
}

/** Always of these two images, never a review's stats, which are by story, since a later approval can change what it's compared with. */
const recordOfRow = (row: Comparable, ahead = false) => records.recordOf(pairOfRow(row), { ahead });

const knownRecord = (row: Comparable) => records.had(pairOfRow(row));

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
  const { hunks } = (await recordOfRow(row)).diff;
  return withPixels(row, (current, golden) => samples.map(({ index }) => ({ golden: cropOf(golden, hunks[index]!.golden), current: cropOf(current, hunks[index]!.current) })));
}

/**
 * What growing crosscuts found for the pairs whose records are had (`scannedId`), kept so coming back to a batch's screen
 * doesn't decode them again, unless some of their images couldn't be. A pair whose record never came is no reason to grow again.
 */
let grown: { readonly id: string; readonly joins: Joins; readonly whole: boolean } | null = null;
const NO_JOINS: Joins = new Map();

/** What one look found, once it's finished, which is all that's offered: its joins are only of the pairs it looked through. */
interface Found {
  /** The pairs whose records it had. */
  readonly looked: ReadonlySet<string>;
  readonly joins: Joins;
  /** How many changed stories it couldn't look at. */
  readonly missed: number;
}

/** What each of a story's hunks holds, for saying which are accepted. */
export const hunkKeysOfRow = async (row: RenderRow): Promise<readonly (string | null)[]> => (isComparable(row) ? (await recordOfRow(row)).keys : []);

/** Asks for the diff image first, so it's posted as soon as the patch starts, and `hurry` can find it from then on. */
async function drawPatch(row: Comparable, patch: GoldenPatch, ahead: boolean): Promise<PatchedGolden> {
  const [{ highlight, diff }, goldenBlob] = await Promise.all([
    highlightOf(row.imageHash, row.goldenHash, { patch, ahead }),
    withImages(row, (current, golden) => {
      const canvas = new OffscreenCanvas(patch.golden.width, patch.golden.height);
      const context = canvas.getContext("2d")!;
      context.imageSmoothingEnabled = false;
      for (const { from, box, toX, toY } of patch.blits) {
        context.drawImage(from === "golden" ? golden : current, box.x, box.y, box.width, box.height, toX, toY, box.width, box.height);
      }
      return canvas.convertToBlob({ type: "image/png" });
    }),
  ]);
  return { images: { golden: URL.createObjectURL(goldenBlob), diff: URL.createObjectURL(highlight) }, diff };
}

const patchId = (row: Comparable, hunks: readonly number[]) => `${pairOf(row)}:${hunks.join()}`;

/** `ahead` is for a story nobody's looking at yet. */
async function patchFor(row: Comparable, accepted: ReadonlySet<string>, ahead = false): Promise<PatchedGolden | null> {
  const { diff, keys } = await recordOfRow(row, ahead);
  const hunks = hunksAccepted(keys, accepted);
  if (hunks.length === 0) return null;
  const patch = patchGolden(diff, hunks);
  if (!ahead) hurry(row.imageHash, row.goldenHash, { kind: "highlight", patch });
  return knownPatches.of(patchId(row, hunks), () => drawPatch(row, patch, ahead));
}

/** Already drawn, so moving to a story that has been shown or got ready never shows what it looked like before. */
function patchKnown(row: Comparable, accepted: ReadonlySet<string>): PatchedGolden | null {
  const record = knownRecord(row);
  return record === undefined ? null : (knownPatches.peek(patchId(row, hunksAccepted(record.keys, accepted))) ?? null);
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
  if (accepted.size > 0 && isComparable(row)) patchFor(row, accepted, true).catch(() => undefined);
}

export interface CrosscutState {
  /** How far through looking for them, in percent, or null once that's done. */
  readonly progress: number | null;
  /** How many changed stories it couldn't look at, even trying again, so what it offers may not be all there is. */
  readonly missed: number;
  /** Looks again, at what it couldn't before. */
  readonly retry: () => void;
  /** Every key accepted, a crosscut's own and each that joined it (`keysOf`). */
  readonly accepted: ReadonlySet<string>;
  readonly offers: readonly Crosscut[];
  /** What's been accepted, whichever stories still have it to show. */
  readonly taken: readonly Crosscut[];
  /** The undecided stories that accepting this leaves nothing different in. */
  readonly finishes: (crosscut: Crosscut) => readonly RenderRow[];
  readonly accept: (crosscut: Crosscut) => void;
  readonly undo: (crosscut: Crosscut) => void;
  /** The crosscut to go through on the batch's page, by key, or null for the first offered. Here, so a story's page can open one. */
  readonly lookingThrough: string | null;
  readonly lookThrough: (key: string) => void;
}

// Still says deltas, their old name, so a browser keeps what it accepted before the rename.
const storageKey = (batchId: string) => `selfie:accepted-deltas:${batchId}`;

function acceptedIn(text: string | null): ReadonlySet<string> {
  try {
    const held: unknown = JSON.parse(text ?? "[]");
    return new Set(Array.isArray(held) ? held.filter((key) => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * Which crosscuts are accepted on this batch, kept for the page, and the same in all its tabs. A change is to what's
 * kept as it's made, since an accept waits on its approval, and an undo or another tab may have changed it by then.
 */
function useAcceptedKeys(batchId: string) {
  const text = useKept(storageKey(batchId));
  const accepted = useMemo(() => acceptedIn(text), [text]);
  const change = (next: (accepted: ReadonlySet<string>) => ReadonlySet<string>) => void kept.change(storageKey(batchId), (now) => JSON.stringify([...next(acceptedIn(now))]));
  return [accepted, change] as const;
}

const scansOf = (pairs: readonly Comparable[]) =>
  pairs.flatMap((row): ScannedRow[] => {
    const record = knownRecord(row);
    return record === undefined ? [] : [{ row, diff: record.diff, keys: record.keys }];
  });

const scannedId = (scans: readonly ScannedRow[]) => scans.map(({ row }) => pairOf(row)).join();

/**
 * Every changed story's hunks and what's in them. `looking` is whether to go on finding that, which every
 * page of a batch does for someone who may decide, so a story's page can say its change is offered. What's
 * found stays. `showing` is whether the page shows how far along it is, which only the batch's own does, so
 * no other page draws again for each percent.
 */
export function useCrosscuts(batchId: string, rows: readonly RenderRow[] | undefined, looking: boolean, showing: boolean): CrosscutState {
  const [accepted, changeAccepted] = useAcceptedKeys(batchId);
  const [found, setFound] = useState<Found | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  // How far along it is, whether or not that's shown, so the batch's page has it right on arriving.
  const latest = useRef<number | null>(null);
  const shown = useRef(showing);
  shown.current = showing;
  const report = (percent: number | null) => {
    latest.current = percent;
    if (percent === null || shown.current) setProgress(percent);
  };
  useEffect(() => {
    if (showing) setProgress(latest.current);
  }, [showing]);
  const [tries, setTries] = useState(0);
  const retry = () => setTries((times) => times + 1);
  const [lookingThrough, lookThrough] = useState<string | null>(null);
  const pairs = useMemo(() => (rows ?? []).filter(isComparable), [rows]);
  const pairsId = useMemo(() => pairs.map(pairOf).join(), [pairs]);

  useEffect(() => {
    if (!looking || pairs.length === 0) {
      report(null);
      return;
    }
    let stopped = false;
    const missedPairs = new Set<string>();
    /** One part of the way there, from one percent to another. A whole percent, so the page only draws again when that changes. What it never could do, it counts by story. */
    const part = async <Item>(items: readonly Item[], rowOf: (item: Item) => Comparable, work: (item: Item) => Promise<unknown>, from: number, to: number) => {
      const failed = await workThrough(items, work, { stopped: () => stopped, done: (share) => report(from + Math.round(share * (to - from))) });
      for (const item of failed) missedPairs.add(pairOf(rowOf(item)));
    };
    const itself = (row: Comparable) => row;
    const firstRow = (samples: readonly Sample[]) => samples[0]!.row;
    void (async () => {
      report(0);
      // Asked for all at once, so what the server keeps is read in as few requests as it takes, and then gone through
      // a few at a time, trying again what failed. What it doesn't keep, the differ works out behind what's on screen.
      for (const row of pairs) recordOfRow(row, true).catch(() => undefined);
      await part(pairs, itself, (row) => recordOfRow(row, true), 0, 90);
      if (stopped) return;
      const scanned = scansOf(pairs);
      if (grown?.id !== scannedId(scanned) || !grown.whole) {
        // Each straggler joins the first crosscut of its size it fits, tried against that crosscut's own pixels, held only for now.
        const missedBefore = missedPairs.size;
        const stragglers = stragglersOf(scanned);
        const crosscuts = [...new Map(stragglers.flatMap(({ crosscuts }) => crosscuts.map((crosscut) => [crosscut.key, crosscut] as const))).values()];
        const samples = new Map<string, Crops>();
        await part(byRow(crosscuts), firstRow, async (wanted) => (await cropsIn(wanted)).forEach((crops, at) => samples.set(wanted[at]!.key, crops)), 90, 95);
        const joins = new Map<string, string>();
        await part(
          byRow(stragglers),
          firstRow,
          async (wanted) =>
            (await cropsIn(wanted)).forEach(({ golden, current }, at) => {
              const { key, crosscuts } = wanted[at]!;
              const joined = crosscuts.find((crosscut) => {
                const sample = samples.get(crosscut.key);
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
      // Missed by story, since stories that look the same share a pair.
      setFound({ looked: new Set(scanned.map(({ row }) => pairOf(row))), joins: grown.joins, missed: pairs.filter((row) => missedPairs.has(pairOf(row))).length });
      report(null);
    })();
    return () => {
      stopped = true;
    };
  }, [looking, pairsId, tries]);

  // A pair it couldn't look at whose record has come since, as its story's own page asks again, is reason to look again,
  // once no look is running, so one that's under way finishes rather than starting over for each record that comes.
  // A look's end sets `found` and clears `latest` together, so one whose record came while it ran is looked again then.
  const late = useSyncExternalStore(records.subscribe, () => (found === null ? "" : pairs.filter((row) => !found.looked.has(pairOf(row)) && knownRecord(row) !== undefined).map(pairOf).join()));
  useEffect(() => {
    if (late !== "" && latest.current === null) retry();
  }, [late, found]);

  const joins = found?.joins ?? NO_JOINS;
  // Of the pairs the look went through and no others, whatever records have come since, so every join is of a scan here.
  const scans = useMemo(() => (found === null ? [] : joinedScans(scansOf(pairs.filter((row) => found.looked.has(pairOf(row)))), found.joins)), [pairs, found]);
  const offers = useMemo(() => offeredCrosscuts(scans, accepted), [scans, accepted]);
  const taken = useMemo(() => acceptedCrosscuts(scans, accepted), [scans, accepted]);
  return {
    progress,
    missed: found?.missed ?? 0,
    retry,
    accepted,
    offers,
    taken,
    finishes: ({ key }) => finishedBy(scans, new Set([...accepted, key])),
    accept: (crosscut) => {
      const keys = keysOf(crosscut, joins);
      changeAccepted((now) => new Set([...now, ...keys]));
    },
    undo: (crosscut) => {
      const keys = new Set(keysOf(crosscut, joins));
      changeAccepted((now) => new Set([...now].filter((key) => !keys.has(key))));
    },
    lookingThrough,
    lookThrough,
  };
}
