// The differ, run in this browser in a Web Worker: a pair's record, how it lines up, and what lights where it
// differs, or its highlight drawn from the mask by `paintDiff`, from the very images on screen. No diff image comes from a server.
import type { GoldenPatch } from "../shared/crosscuts.ts";
import type { DiffRecord } from "../shared/derived.ts";
import { imageUrl, RequestError } from "./api.ts";
import type { DifferFailure, DifferMessage, DifferReply, DifferRequest, Highlighted, Light, LinedUpAnswer, LineupOf, Wanted } from "./differ.worker.ts";
import { useFetched } from "./hooks.ts";
import { Known } from "./known.ts";

/** Each holds one compressed diff image, and this is plenty for what's on screen, what's next, and going back a little. */
const HIGHLIGHTS_KEPT = 16;

let worker: Worker | null = null;
let asked = 0;
const waiting = new Map<number, { readonly resolve: (reply: Exclude<DifferReply, DifferFailure>) => void; readonly reject: (error: Error) => void }>();
/** What's been asked for ahead of anyone seeing it, by what it is, so it can be hurried once someone does, and back. */
const aheadIds = new Map<string, number>();
const aheadKeys = new Map<number, string>();

const forgetAhead = (id: number) => {
  const key = aheadKeys.get(id);
  if (key === undefined) return;
  aheadKeys.delete(id);
  aheadIds.delete(key);
};

function differ(): Worker {
  if (worker !== null) return worker;
  const started = new Worker(new URL("./differ.worker.ts", import.meta.url), { type: "module" });
  started.addEventListener("message", ({ data }: MessageEvent<DifferReply>) => {
    const waiter = waiting.get(data.id);
    waiting.delete(data.id);
    forgetAhead(data.id);
    // As the Web Worker's failure was: a `RequestError` whenever an image didn't come, and for good otherwise, as when
    // this browser decodes an image as other pixels.
    if ("error" in data) waiter?.reject(data.request === undefined ? new Error(data.error) : new RequestError(data.request.code, data.error, null, data.request.status));
    else waiter?.resolve(data);
  });
  // Only for one that couldn't load, since it answers every failure itself. The next ask starts another.
  started.addEventListener("error", (event) => {
    for (const { reject } of waiting.values()) reject(new Error(event.message || "This browser couldn't start the differ."));
    waiting.clear();
    aheadIds.clear();
    aheadKeys.clear();
    worker = null;
  });
  worker = started;
  return started;
}

/** Absolute, since the worker's own URL is under `/assets/`. */
const fetched = (hash: string): DifferRequest["current"] => ({ url: new URL(imageUrl(hash), location.href).href, hash });

const keyOf = (current: string, golden: string, wanted: Wanted) => `${current}/${golden}:${JSON.stringify(wanted)}`;

interface Answers {
  readonly record: { readonly record: DiffRecord };
  readonly highlight: Highlighted;
  readonly lineup: LinedUpAnswer;
  readonly light: Light;
}
type AnswerTo<Kind extends Wanted["kind"]> = Answers[Kind];

function ask<W extends Wanted>(current: string, golden: string, wanted: W, ahead: boolean): Promise<AnswerTo<W["kind"]>> {
  const id = ++asked;
  if (ahead) {
    const key = keyOf(current, golden, wanted);
    aheadIds.set(key, id);
    aheadKeys.set(id, key);
  }
  return new Promise((resolve, reject) => {
    // The Web Worker answers each kind of request with its own kind of answer.
    waiting.set(id, { resolve: (reply) => resolve(reply as unknown as AnswerTo<W["kind"]>), reject });
    differ().postMessage({ id, current: fetched(current), golden: fetched(golden), ahead, ...wanted } satisfies DifferRequest);
  });
}

/** Someone's looking at what was asked for ahead, so it goes with what's on screen. */
export function hurry(current: string, golden: string, wanted: Wanted = { kind: "highlight", patch: null }): void {
  const id = aheadIds.get(keyOf(current, golden, wanted));
  if (id === undefined) return;
  forgetAhead(id);
  worker?.postMessage({ hurry: id } satisfies DifferMessage);
}

/**
 * Two stored images' record, made as Node makes it, from the images this browser decodes, which it uses only if
 * they hash to what they were fetched by. `ahead` is for a story nobody's looking at yet.
 */
export const computedRecord = async (current: string, golden: string, { ahead = false }: { readonly ahead?: boolean } = {}): Promise<DiffRecord> =>
  (await ask(current, golden, { kind: "record" }, ahead)).record;

/**
 * The diff image of two stored images, against the golden with a patch redrawn onto it if there is one, and the diff
 * it draws. `ahead` is for a story nobody's looking at yet, which is drawn only once nothing on screen is waiting.
 */
export const highlightOf = (current: string, golden: string, { patch = null, ahead = false }: { readonly patch?: GoldenPatch | null; readonly ahead?: boolean } = {}): Promise<Highlighted> =>
  ask(current, golden, { kind: "highlight", patch }, ahead);

/** Each is a few boxes, so this is plenty for a batch. */
const LINEUPS_KEPT = 200;
const knownLineups = new Known<LinedUpAnswer>(LINEUPS_KEPT);

/** How two stored images line up. `ahead` is for a story nobody's looking at yet. */
export function lineupOf(current: string, golden: string, { patch, mergeDistance }: LineupOf, ahead = false): Promise<LinedUpAnswer> {
  const wanted = { kind: "lineup", patch, mergeDistance } as const;
  if (!ahead) hurry(current, golden, wanted);
  return knownLineups.of(keyOf(current, golden, wanted), () => ask(current, golden, wanted, ahead));
}

/** What lights where they differ, for the size they're shown at. Whoever asks closes its bitmaps. */
export const lightOf = (current: string, golden: string, { patch, mergeDistance }: LineupOf, { ratio, halo, columns }: { readonly ratio: number; readonly halo: number; readonly columns: number }): Promise<Light> =>
  ask(current, golden, { kind: "light", patch, mergeDistance, ratio, halo, columns }, false);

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
