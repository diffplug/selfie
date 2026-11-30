// A pair's record, for everything a page shows of its diff: a list's pixel stats, a story's hunks, and
// the keys deltas are found by. What this tab has already, then what the server keeps, read for many
// pairs at once, then the differ in this browser's Web Worker, which a local page keeps on `selfie ui`'s
// server so that no page works it out again. See docs/specs/system.md -> Diffs and grouping.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ImagePair } from "selfie-store";
import type { HeldDerived, PixelDiff, RenderRow } from "../shared/api.ts";
import { DIFF_TAG, readRecord, recordText, type DiffRecord } from "../shared/derived.ts";
import { isComparable, type Comparable } from "../shared/deltas.ts";
import { SYNC_LIMITS } from "../shared/sync-api.ts";
import { fetchDerived, putDerived, RequestError } from "./api.ts";
import { isHosted } from "./base.ts";
import { computedRecord, hurryRecord } from "./differ.ts";
import { useFetched } from "./hooks.ts";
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
  /** Runs `read` once whatever else is asking right now has asked, so they're read together. */
  readonly soon?: (read: () => void) => void;
}

export interface Records {
  /** A pair's record, from wherever it's quickest to have. `ahead` is for a story nobody's looking at yet. */
  recordOf(pair: ImagePair, options?: { readonly ahead?: boolean }): Promise<DiffRecord>;
  /** A pair's record if it's had, the error it last couldn't be had for, or undefined while neither. */
  known(pair: ImagePair): DiffRecord | Error | undefined;
  /** Holds a record made somewhere else, as a story's fixture is. */
  hold(pair: ImagePair, record: DiffRecord): void;
  /** Hears whenever what's known changes, and says how to stop. */
  subscribe(listener: () => void): () => void;
  /** How many times what's known has changed. */
  version(): number;
}

export const pairId = ({ current, golden }: ImagePair) => `${current}/${golden}`;
const encoder = new TextEncoder();

interface Asked {
  readonly pair: ImagePair;
  readonly resolve: (text: string | null) => void;
  readonly reject: (error: unknown) => void;
}

export function recordsFrom({ read, compute, hurry, keep, soon = (later) => void setTimeout(later, 0) }: RecordSources): Records {
  const records = new Known<DiffRecord>();
  const failures = new Map<string, Error>();
  /** Pairs someone's looking at, which are worked out with what's on screen, however they were first asked for. */
  const onScreen = new Set<string>();

  const listeners = new Set<() => void>();
  let version = 0;
  let telling = false;
  /** Once for everything that arrived together, as a whole read's records do. */
  const changed = () => {
    version++;
    if (telling) return;
    telling = true;
    queueMicrotask(() => {
      telling = false;
      for (const listener of listeners) listener();
    });
  };

  let asking: Asked[] = [];
  /** Set once the server has said it has no way to read a record, as one from before records says. */
  let readsNothing = false;

  const readAsked = async () => {
    const asked = asking;
    asking = [];
    try {
      const held = readsNothing ? [] : await read(asked.map(({ pair }) => pair));
      const texts = new Map(held.map((one) => [pairId(one), one.text]));
      for (const { pair, resolve } of asked) resolve(texts.get(pairId(pair)) ?? null);
    } catch (error) {
      if (!(error instanceof RequestError && error.status === 404)) {
        for (const { reject } of asked) reject(error);
        return;
      }
      readsNothing = true;
      for (const { resolve } of asked) resolve(null);
    }
  };

  /** What the server keeps of a pair, read with every other pair asked for meanwhile. */
  const heldText = (pair: ImagePair) =>
    new Promise<string | null>((resolve, reject) => {
      if (asking.length === 0) soon(() => void readAsked());
      asking.push({ pair, resolve, reject });
    });

  const work = async (pair: ImagePair, ahead: boolean): Promise<DiffRecord> => {
    const text = await heldText(pair);
    // Anything this code can't make sense of, as from another version of it, is worked out again.
    const held = text === null ? null : readRecord(text);
    if (held !== null) return held;
    const record = await compute(pair, ahead && !onScreen.has(pairId(pair)));
    const kept = recordText(record);
    // Larger than any server takes, which every reader works out for itself.
    if (keep !== null && encoder.encode(kept).length <= SYNC_LIMITS.derivedBytes) keep(pair, kept).catch(() => undefined);
    return record;
  };

  return {
    recordOf(pair, { ahead = false } = {}) {
      const id = pairId(pair);
      const held = records.peek(id);
      if (held !== undefined) return Promise.resolve(held);
      if (!ahead) {
        onScreen.add(id);
        hurry(pair);
      }
      return records.of(id, () => work(pair, ahead)).then(
        (record) => {
          failures.delete(id);
          changed();
          return record;
        },
        (error: unknown) => {
          failures.set(id, error instanceof Error ? error : new Error(String(error)));
          changed();
          throw error;
        },
      );
    },
    known(pair) {
      const id = pairId(pair);
      return records.peek(id) ?? failures.get(id);
    },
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
  hurry: ({ current, golden }) => hurryRecord(current, golden),
  keep: isHosted ? null : (pair, text) => putDerived(pair, DIFF_TAG, text),
});

/** The pair a changed row's record is of. */
export const pairOfRow = ({ imageHash, goldenHash }: Comparable): ImagePair => ({ current: imageHash, golden: goldenHash });

/** A pair's record, for what's on screen, as soon as it's had, or why it couldn't be. Null for no pair. */
export function useRecord(pair: ImagePair | null): { readonly record: DiffRecord | null; readonly error: RequestError | null } {
  const id = pair === null ? null : pairId(pair);
  const { data, error } = useFetched(id, () => records.recordOf(pair!));
  const known = pair === null ? undefined : records.known(pair);
  return { record: data ?? (known === undefined || known instanceof Error ? null : known), error };
}

export interface RowDiffs {
  /** A changed row's diff, once its record is had. */
  readonly diffOf: (row: RenderRow) => PixelDiff | null;
  /** Whether a changed row's record is still to come. */
  readonly pending: (row: RenderRow) => boolean;
}

/** What a list says of each row's pixels. Asks for every changed row's record at once, ahead of anything on screen. */
export function useRowDiffs(rows: readonly RenderRow[]): RowDiffs {
  const version = useSyncExternalStore(records.subscribe, records.version);
  const pairs = useMemo(() => rows.filter(isComparable).map(pairOfRow), [rows]);
  const pairsId = useMemo(() => pairs.map(pairId).join(), [pairs]);
  useEffect(() => {
    for (const pair of pairs) records.recordOf(pair, { ahead: true }).catch(() => undefined);
  }, [pairsId]);
  return useMemo(() => {
    const knownOf = (row: RenderRow) => (isComparable(row) ? records.known(pairOfRow(row)) : null);
    return {
      diffOf: (row) => {
        const known = knownOf(row);
        return known === null || known === undefined || known instanceof Error ? null : known.diff;
      },
      pending: (row) => knownOf(row) === undefined,
    };
  }, [version]);
}
