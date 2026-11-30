// The differ, run in this browser in a Web Worker: a pair's diff, and its highlight drawn from the
// mask by `paintDiff`, from the very images on screen. No diff image comes from a server.
import type { BoundingBox } from "../shared/api.ts";
import { imageUrl } from "./api.ts";
import type { DifferMessage, DifferReply, DifferRequest, Highlighted } from "./differ.worker.ts";
import { useFetched } from "./hooks.ts";
import { Known } from "./known.ts";

/** Each holds one compressed diff image, and this is plenty for what's on screen, what's next, and going back a little. */
const HIGHLIGHTS_KEPT = 16;

let worker: Worker | null = null;
let asked = 0;
const waiting = new Map<number, { readonly resolve: (reply: Highlighted) => void; readonly reject: (error: Error) => void }>();
/** What's been asked for ahead of anyone seeing it, by what it is, so it can be hurried once someone does. */
const aheadIds = new Map<string, number>();

function differ(): Worker {
  if (worker !== null) return worker;
  const started = new Worker(new URL("./differ.worker.ts", import.meta.url), { type: "module" });
  started.addEventListener("message", ({ data }: MessageEvent<DifferReply>) => {
    const waiter = waiting.get(data.id);
    waiting.delete(data.id);
    for (const [key, id] of aheadIds) if (id === data.id) aheadIds.delete(key);
    if ("error" in data) waiter?.reject(new Error(data.error));
    else waiter?.resolve(data);
  });
  // Only for one that couldn't load, since it answers every failure itself. The next ask starts another.
  started.addEventListener("error", (event) => {
    for (const { reject } of waiting.values()) reject(new Error(event.message || "This browser couldn't start the differ."));
    waiting.clear();
    aheadIds.clear();
    worker = null;
  });
  worker = started;
  return started;
}

/** Absolute, since the worker's own URL is under `/assets/`. */
const fetched = (hash: string): DifferRequest["current"] => ({ url: new URL(imageUrl(hash), location.href).href, hash });

const keyOf = (current: string, golden: string, settled: readonly BoundingBox[]) => `${current}/${golden}:${JSON.stringify(settled)}`;

/**
 * Two stored images compared, and the diff image, with what's settled drawn as what didn't change. `ahead` is for a
 * story nobody's looking at yet, which is drawn only once nothing on screen is waiting.
 */
export function highlightOf(current: string, golden: string, { settled = [], ahead = false }: { readonly settled?: readonly BoundingBox[]; readonly ahead?: boolean } = {}): Promise<Highlighted> {
  const id = ++asked;
  if (ahead) aheadIds.set(keyOf(current, golden, settled), id);
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    differ().postMessage({ id, current: fetched(current), golden: fetched(golden), settled, ahead } satisfies DifferRequest);
  });
}

/** Someone's looking at what was asked for ahead, so it goes with what's on screen. */
export function hurry(current: string, golden: string, settled: readonly BoundingBox[] = []): void {
  const key = keyOf(current, golden, settled);
  const id = aheadIds.get(key);
  if (id === undefined) return;
  aheadIds.delete(key);
  worker?.postMessage({ hurry: id } satisfies DifferMessage);
}

const knownHighlights = new Known<string>(HIGHLIGHTS_KEPT, (url) => URL.revokeObjectURL(url));

const highlightUrl = (current: string, golden: string, ahead: boolean) => {
  if (!ahead) hurry(current, golden);
  return knownHighlights.of(`${current}/${golden}`, async () => URL.createObjectURL((await highlightOf(current, golden, { ahead })).highlight));
};

/** Has the story after this one's highlight drawn before someone gets to it, once what's on screen is. */
export function prepareHighlight(current: string, golden: string): void {
  highlightUrl(current, golden, true).catch(() => undefined);
}

/** The diff image's URL once it's drawn, or why it couldn't be. */
export interface Highlight {
  readonly url: string | null;
  readonly error: Error | null;
}

/** The diff image of these two, once it's drawn, or null for no pair. */
export function useHighlight(current: string | null, golden: string | null): Highlight {
  const id = current === null || golden === null ? null : `${current}/${golden}`;
  const { data, error } = useFetched(id, () => highlightUrl(current!, golden!, false));
  return { url: data ?? (id === null ? null : (knownHighlights.peek(id) ?? null)), error };
}
