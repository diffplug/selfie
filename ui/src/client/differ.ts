// The differ, run in this browser in a Web Worker: a pair's diff, and its highlight drawn from the
// mask by `paintDiff`, from the very images on screen. No diff image comes from a server.
import type { BoundingBox } from "../shared/api.ts";
import { imageUrl } from "./api.ts";
import type { DifferReply, DifferRequest, Highlighted } from "./differ.worker.ts";
import { useFetched } from "./hooks.ts";
import { Known } from "./known.ts";

/** Each holds one compressed diff image, and this is plenty for what's on screen, what's next, and going back a little. */
const HIGHLIGHTS_KEPT = 16;

let worker: Worker | null = null;
let asked = 0;
const waiting = new Map<number, { readonly resolve: (reply: Highlighted) => void; readonly reject: (error: Error) => void }>();

function differ(): Worker {
  if (worker !== null) return worker;
  const started = new Worker(new URL("./differ.worker.ts", import.meta.url), { type: "module" });
  started.addEventListener("message", ({ data }: MessageEvent<DifferReply>) => {
    const waiter = waiting.get(data.id);
    waiting.delete(data.id);
    if ("error" in data) waiter?.reject(new Error(data.error));
    else waiter?.resolve(data);
  });
  // Only for one that couldn't load, since it answers every failure itself. The next ask starts another.
  started.addEventListener("error", (event) => {
    for (const { reject } of waiting.values()) reject(new Error(event.message || "This browser couldn't start the differ."));
    waiting.clear();
    worker = null;
  });
  worker = started;
  return started;
}

/** Absolute, since the worker's own URL is under `/assets/`. */
const fetched = (hash: string): DifferRequest["current"] => ({ url: new URL(imageUrl(hash), location.href).href, hash });

/** Two stored images compared, and the diff image, with what's settled drawn as what didn't change. */
export function highlightOf(current: string, golden: string, settled: readonly BoundingBox[] = []): Promise<Highlighted> {
  const id = ++asked;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    differ().postMessage({ id, current: fetched(current), golden: fetched(golden), settled } satisfies DifferRequest);
  });
}

const knownHighlights = new Known<string>(HIGHLIGHTS_KEPT, (url) => URL.revokeObjectURL(url));

const highlightUrl = (current: string, golden: string) =>
  knownHighlights.of(`${current}/${golden}`, async () => URL.createObjectURL((await highlightOf(current, golden)).highlight));

/** Has the story after this one's highlight drawn before someone gets to it. */
export function prepareHighlight(current: string, golden: string): void {
  highlightUrl(current, golden).catch(() => undefined);
}

/** The diff image's URL once it's drawn, or why it couldn't be. */
export interface Highlight {
  readonly url: string | null;
  readonly error: Error | null;
}

/** The diff image of these two, once it's drawn, or null for no pair. */
export function useHighlight(current: string | null, golden: string | null): Highlight {
  const id = current === null || golden === null ? null : `${current}/${golden}`;
  const { data, error } = useFetched(id, () => highlightUrl(current!, golden!));
  return { url: data ?? (id === null ? null : (knownHighlights.peek(id) ?? null)), error };
}
