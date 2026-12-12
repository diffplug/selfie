// A pair's record, for everything a page shows of its diff: a list's pixel stats, a story's hunks, and
// the keys crosscuts are found by. What this tab has already, then what the server keeps, read for many
// pairs at once, then the differ in this browser's Web Worker, which a local page keeps on `selfie ui`'s
// server so that no page works it out again. See docs/specs/system.md -> Diffs and grouping.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ImagePair } from "selfie-store";
import type { HeldDerived, PixelDiff, RenderRow } from "../shared/api.ts";
import { DIFF_TAG, readRecord, recordText, type DiffRecord } from "../shared/derived.ts";
import { isComparable, type Comparable } from "../shared/crosscuts.ts";
import { SYNC_LIMITS } from "../shared/sync-api.ts";
import { fetchDerived, putDerived } from "./api.ts";
import { isHosted } from "./base.ts";
import { computedRecord, hurry } from "./differ.ts";
import { Known } from "./known.ts";

/** Where records come from, and go, which a test gives its own of. */
export interface RecordSources {
  /** What the server keeps of these pairs under `DIFF_TAG`, as `fetchDerived` answers. */
  readonly read: (pairs: readonly ImagePair[]) => Promise<readonly HeldDerived[]>;
  /** The pair worked out here. `ahead` is for a story nobody's looking at yet. */
  readonly compute: (pair: ImagePair, ahead: boolean) => Promise<DiffRecord>;
  /** Someone's looking at a pair whose record was asked for ahead. */
  readonly hurry: (pair: ImagePair) => void;
  /** Keeps what was worked out here where the next page reads it, or null where nothing may be kept. */
  readonly keep: ((pair: ImagePair, text: string) => Promise<unknown>) | null;
}

export interface Records {
  /** A pair's record, from wherever it's quickest to have. `ahead` is for a story nobody's looking at yet. */
  recordOf(pair: ImagePair, options?: { readonly ahead?: boolean; readonly verified?: boolean }): Promise<DiffRecord>;
  /** A verified record must have been computed from the two hash-checked images in this tab. */
  had(pair: ImagePair, verified?: boolean): DiffRecord | undefined;
  /** The error a pair's record last couldn't be had for, until it's asked for again. */
  failed(pair: ImagePair): Error | undefined;
  /** Holds a record made somewhere else, as a story's fixture is. */
  hold(pair: ImagePair, record: DiffRecord): void;
  /** Hears, at most once a frame, whenever what's had or failed changes, and says how to stop. */
  subscribe(listener: () => void): () => void;
  /** How many times what's had or failed has changed. */
  version(): number;
}

export const pairId = ({ current, golden }: ImagePair) => `${current}/${golden}`;
const encoder = new TextEncoder();

interface Asked {
  readonly pair: ImagePair;
  readonly resolve: (text: string | null) => void;
  readonly reject: (error: unknown) => void;
}

export function recordsFrom({ read, compute, hurry: hurryPair, keep }: RecordSources): Records {
  const records = new Known<DiffRecord>();
  // Preview reads may finish after a computation. A server record never displaces a verified one.
  const checked = new Known<DiffRecord>();
  const had = (id: string, verified = false) => checked.peek(id) ?? (verified ? undefined : records.peek(id));
  const failures = new Map<string, Error>();
  /** Pairs someone's looking at, which are worked out with what's on screen, however they were first asked for. */
  const onScreen = new Set<string>();

  const listeners = new Set<() => void>();
  let version = 0;
  let telling = false;
  const changed = () => {
    version++;
    if (telling) return;
    telling = true;
    const tell = () => {
      telling = false;
      for (const listener of listeners) listener();
    };
    // Once a frame, where there are frames, so a list isn't drawn again for every record of a batch the differ answers.
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(tell);
    else queueMicrotask(tell);
  };

  let asking: Asked[] = [];
  const readAsked = async () => {
    const asked = asking;
    asking = [];
    try {
      const texts = new Map((await read(asked.map(({ pair }) => pair))).map((held) => [pairId(held), held.text]));
      for (const { pair, resolve } of asked) resolve(texts.get(pairId(pair)) ?? null);
    } catch (error) {
      for (const { reject } of asked) reject(error);
    }
  };

  /** What the server keeps of a pair, read with every other pair asked for in this turn of the event loop. */
  const heldText = (pair: ImagePair) =>
    new Promise<string | null>((resolve, reject) => {
      if (asking.length === 0) setTimeout(() => void readAsked(), 0);
      asking.push({ pair, resolve, reject });
    });

  const verify = (pair: ImagePair, ahead: boolean) =>
    checked.of(pairId(pair), () => compute(pair, ahead && !onScreen.has(pairId(pair))));

  const work = async (pair: ImagePair, ahead: boolean): Promise<DiffRecord> => {
    const text = await heldText(pair);
    // Anything this code can't make sense of, as from another version of it, is worked out again.
    const held = text === null ? null : readRecord(text);
    if (held !== null) return held;
    const record = await verify(pair, ahead);
    const kept = recordText(record);
    // Larger than any server takes, which every reader works out for itself.
    if (keep !== null && encoder.encode(kept).length <= SYNC_LIMITS.derivedBytes) keep(pair, kept).catch(() => undefined);
    return record;
  };

  return {
    recordOf(pair, { ahead = false, verified = false } = {}) {
      const id = pairId(pair);
      const held = had(id, verified);
      if (held !== undefined) return Promise.resolve(held);
      if (!ahead) {
        onScreen.add(id);
        hurryPair(pair);
      }
      if (failures.delete(id)) changed();
      const reading = verified ? verify(pair, ahead) : records.of(id, () => work(pair, ahead));
      return reading.then(
        (record) => {
          failures.delete(id);
          changed();
          return checked.peek(id) ?? record;
        },
        (error: unknown) => {
          // A failed verification must never substitute a preview for a decision.
          const ready = checked.peek(id);
          if (ready !== undefined) return ready;
          if (!verified) failures.set(id, error instanceof Error ? error : new Error(String(error)));
          changed();
          throw error;
        },
      );
    },
    had: (pair, verified) => had(pairId(pair), verified),
    failed: (pair) => failures.get(pairId(pair)),
    hold(pair, record) {
      records.set(pairId(pair), record);
      failures.delete(pairId(pair));
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    version: () => version,
  };
}

/** Every page's: in the cloud, a browser keeps nothing it works out, since only the route's access would need to change. */
export const records = recordsFrom({
  read: (pairs) => fetchDerived(DIFF_TAG, pairs),
  compute: ({ current, golden }, ahead) => computedRecord(current, golden, { ahead }),
  hurry: ({ current, golden }) => hurry(current, golden, { kind: "record" }),
  keep: isHosted ? null : (pair, text) => putDerived(pair, DIFF_TAG, text),
});

/** The pair a changed row's record is of. */
export const pairOfRow = ({ imageHash, goldenHash }: Comparable): ImagePair => ({ current: imageHash, golden: goldenHash });

const useRecordsVersion = () => useSyncExternalStore(records.subscribe, records.version);

/** A pair's record, for what's on screen, as soon as it's had, or why it couldn't be. Null for no pair. */
export function useRecord(pair: ImagePair | null): { readonly record: DiffRecord | null; readonly error: Error | null } {
  useRecordsVersion();
  const id = pair === null ? null : pairId(pair);
  useEffect(() => {
    if (pair !== null) records.recordOf(pair).catch(() => undefined);
  }, [id]);
  return { record: (pair && records.had(pair)) ?? null, error: (pair && records.failed(pair)) ?? null };
}

export interface RowDiffs {
  /** A changed row's diff, once its record is had. */
  readonly diffOf: (row: RenderRow) => PixelDiff | null;
  /** Whether a changed row's record is still to come. */
  readonly pending: (row: RenderRow) => boolean;
}

/** What a list says of each row's pixels. Asks for every changed row's record at once, ahead of anything on screen. */
export function useRowDiffs(rows: readonly RenderRow[]): RowDiffs {
  const version = useRecordsVersion();
  const pairs = useMemo(() => rows.filter(isComparable).map(pairOfRow), [rows]);
  const pairsId = useMemo(() => pairs.map(pairId).join(), [pairs]);
  useEffect(() => {
    for (const pair of pairs) records.recordOf(pair, { ahead: true }).catch(() => undefined);
  }, [pairsId]);
  return useMemo(
    () => ({
      diffOf: (row) => (isComparable(row) ? (records.had(pairOfRow(row))?.diff ?? null) : null),
      pending: (row) => isComparable(row) && records.had(pairOfRow(row)) === undefined && records.failed(pairOfRow(row)) === undefined,
    }),
    [version],
  );
}
