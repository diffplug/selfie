// The differ, off the page's own thread: decodes a pair, diffs it, and makes its record, lines it up, or draws its
// highlight or its light, so a tall image never holds up scrolling or a keystroke. Uses nothing only a page has.
import type { RawImage } from "selfie-store";
import type { PixelDiff } from "../shared/api.ts";
import { redrawGolden, type GoldenPatch } from "../shared/crosscuts.ts";
import { recordOf, type DiffRecord } from "../shared/derived.ts";
import { paintDiff } from "../shared/diff-image.ts";
import { describeHunks, diffImages } from "../shared/differ/diff.ts";
import { edgesOf, lineUp, paintLight, type Edges, type LinedUp, type Lineup } from "../shared/lineup.ts";
import { pixelsOf, STRIP_ROWS } from "./pixels.ts";
import { RequestError } from "./request-error.ts";

interface Fetched {
  readonly url: string;
  readonly hash: string;
}

/** The golden with accepted crosscuts redrawn onto it if there's a patch, and how near changes are to be one. */
export interface LineupOf {
  readonly patch: GoldenPatch | null;
  readonly mergeDistance: number;
}

/**
 * A pair's record, its highlight, how it lines up, or what lights where it differs. Light is for the size it's shown at: `ratio` is
 * device pixels to an image pixel, which past 1 is no sharper, `halo` how far its glow spreads in those, and `columns` how many the page is folded into.
 */
export type Wanted =
  | { readonly kind: "record" }
  | { readonly kind: "highlight"; readonly patch: GoldenPatch | null }
  | ({ readonly kind: "lineup" } & LineupOf)
  | ({ readonly kind: "light"; readonly ratio: number; readonly halo: number; readonly columns: number } & LineupOf);

export type DifferRequest = {
  readonly id: number;
  readonly current: Fetched;
  readonly golden: Fetched;
  /** For a story nobody's looking at yet. */
  readonly ahead: boolean;
} & Wanted;

/** A request, or one asked for ahead to draw with what's on screen, since someone's looking at it now. */
export type DifferMessage = DifferRequest | { readonly hurry: number };

/** Why it couldn't answer, with a `RequestError`'s code and status when an image didn't come, which say whether trying again could work. */
export interface DifferFailure {
  readonly id: number;
  readonly error: string;
  readonly request?: { readonly code: string; readonly status: number | null };
}

/** A highlight, with the diff it draws. */
export interface Highlighted {
  readonly highlight: Blob;
  readonly diff: PixelDiff;
}

/** Where a lineup differs, to draw over it stretched to its size. */
export interface Light {
  /** Exactly the pixels that differ. */
  readonly exact: ImageBitmap;
  /** A glow around those, small, to be drawn smoothed. */
  readonly glow: ImageBitmap;
  readonly edges: Edges;
}

export interface LinedUpAnswer {
  readonly lineup: Lineup;
  /** What's left against the golden as redrawn. */
  readonly diff: PixelDiff;
}

export type DifferReply = { readonly id: number; readonly record: DiffRecord } | ({ readonly id: number } & (Highlighted | LinedUpAnswer | Light)) | DifferFailure;

/** `paintDiff`, a strip at a time so a tall image's highlight is never held whole as RGB beside the canvas it's drawn on, as a PNG. */
async function highlightOf(current: RawImage, mask: Uint8Array): Promise<Blob> {
  const { width, height } = current;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d")!;
  const strip = new ImageData(width, Math.min(height, STRIP_ROWS));
  strip.data.fill(255);
  for (let top = 0; top < height; top += STRIP_ROWS) {
    const rows = Math.min(height - top, STRIP_ROWS);
    const { pixels } = paintDiff({ width, height: rows, pixels: current.pixels.subarray(top * width * 3, (top + rows) * width * 3) }, mask.subarray(top * width, (top + rows) * width));
    for (let from = 0, to = 0; from < pixels.length; from += 3, to += 4) {
      strip.data[to] = pixels[from]!;
      strip.data[to + 1] = pixels[from + 1]!;
      strip.data[to + 2] = pixels[from + 2]!;
    }
    context.putImageData(strip, 0, top, 0, 0, width, rows);
  }
  return canvas.convertToBlob({ type: "image/png" });
}

interface Diffed {
  readonly pair: string;
  readonly current: RawImage;
  readonly golden: RawImage;
  readonly diff: PixelDiff;
  readonly mask: Uint8Array;
}

/**
 * The last pair diffed on screen, since its highlight usually comes right after its record, and redrawing it with
 * accepted crosscuts right after its own highlight. A record asked for ahead isn't kept, since no highlight follows most of them.
 */
let last: Diffed | null = null;

const pairOf = ({ current, golden }: DifferRequest) => `${current.hash}/${golden.hash}`;

async function decodedPair({ current, golden }: DifferRequest): Promise<readonly [RawImage, RawImage]> {
  last = null;
  return Promise.all([pixelsOf(current.url, current.hash), pixelsOf(golden.url, golden.hash)]);
}

async function recordAnswer(request: DifferRequest): Promise<DiffRecord> {
  const [current, golden] = await decodedPair(request);
  const { diff, mask } = diffImages(current, golden);
  if (!request.ahead) last = { pair: pairOf(request), current, golden, diff, mask };
  return recordOf(current, golden, diff);
}

/** With a patch, the hunks left are explained again against the patched golden, since a move pairs blocks across hunks. */
async function diffedPair(request: DifferRequest, patch: GoldenPatch | null): Promise<Diffed> {
  if (last?.pair !== pairOf(request)) {
    const [current, golden] = await decodedPair(request);
    last = { pair: pairOf(request), current, golden, ...diffImages(current, golden) };
  }
  if (patch === null) return last;
  const golden = redrawGolden(last.current, last.golden, patch);
  return { ...last, golden, ...describeHunks(last.current, golden, patch.left) };
}

async function highlightAnswer(request: DifferRequest, patch: GoldenPatch | null): Promise<Highlighted> {
  const { current, diff, mask } = await diffedPair(request, patch);
  return { highlight: await highlightOf(current, mask), diff };
}

/**
 * The pairs last lined up, the newest last: what's on screen, which is lit again on every zoom, what's next, with and without
 * its crosscuts, and what came before. Each is mostly its mask, a byte a pixel.
 */
const lined: { readonly id: string; readonly diff: PixelDiff; readonly linedUp: LinedUp }[] = [];
const LINED_KEPT = 4;

async function linedUpPair(request: DifferRequest, { patch, mergeDistance }: LineupOf): Promise<(typeof lined)[number]> {
  const id = JSON.stringify([pairOf(request), mergeDistance, patch]);
  const at = lined.findIndex((each) => each.id === id);
  const [had] = at < 0 ? [] : lined.splice(at, 1);
  let found = had;
  if (found === undefined) {
    // Dropped first, so there's room for this one's pixels.
    if (lined.length === LINED_KEPT) lined.shift();
    const { current, golden, diff, mask } = await diffedPair(request, patch);
    found = { id, diff, linedUp: lineUp(current, golden, { diff, mask }, mergeDistance) };
  }
  lined.push(found);
  return found;
}

/** Small, so that drawn large again it's blurred, which works in every browser, where a canvas's own `filter` isn't in Safari. */
function glowOf(exact: OffscreenCanvas, halo: number): ImageBitmap {
  const { width, height } = exact;
  const small = new OffscreenCanvas(Math.max(1, Math.ceil(width / halo)), Math.max(1, Math.ceil(height / halo)));
  const shrinking = small.getContext("2d")!;
  shrinking.imageSmoothingQuality = "high";
  shrinking.drawImage(exact, 0, 0, small.width, small.height);
  // Over itself, since shrinking leaves a thin line faint. Twice is four of it.
  for (let pass = 0; pass < 2; pass++) shrinking.drawImage(small, 0, 0);
  return small.transferToImageBitmap();
}

async function lightAnswer(request: DifferRequest, { ratio, halo, columns, ...of }: Extract<Wanted, { readonly kind: "light" }>): Promise<Light> {
  const { linedUp: { lineup, mask } } = await linedUpPair(request, of);
  const { width, height, pixels } = paintLight(lineup, mask, Math.min(1, ratio));
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.putImageData(new ImageData(pixels, width, height), 0, 0);
  const glow = glowOf(canvas, Math.max(2, halo * Math.min(1, 1 / ratio)));
  return { exact: canvas.transferToImageBitmap(), glow, edges: edgesOf(lineup, mask, columns) };
}

async function answer(request: DifferRequest): Promise<Exclude<DifferReply, DifferFailure>> {
  const { id } = request;
  switch (request.kind) {
    case "record":
      return { id, record: await recordAnswer(request) };
    case "highlight":
      return { id, ...(await highlightAnswer(request, request.patch)) };
    case "lineup": {
      const { diff, linedUp: { lineup } } = await linedUpPair(request, request);
      return { id, lineup, diff };
    }
    case "light":
      return { id, ...(await lightAnswer(request, request)) };
  }
}

/**
 * One pair at a time, so a page asking for several never holds all of their pixels at once. What's on screen
 * comes before what's asked for ahead, and of each, the newest first, since that's nearest where someone is.
 */
const onScreen: DifferRequest[] = [];
const ahead: DifferRequest[] = [];
let working = false;

const next = () => onScreen.pop() ?? ahead.pop();

async function work(): Promise<void> {
  working = true;
  for (let request = next(); request !== undefined; request = next()) {
    const { id } = request;
    try {
      const reply = await answer(request);
      postMessage(reply, { transfer: "exact" in reply ? [reply.exact, reply.glow] : [] });
    } catch (error) {
      const failed: DifferFailure = { id, error: error instanceof Error ? error.message : String(error) };
      postMessage(error instanceof RequestError ? { ...failed, request: { code: error.code, status: error.status } } : failed);
    }
  }
  working = false;
}

addEventListener("message", ({ data }: MessageEvent<DifferMessage>) => {
  if ("hurry" in data) {
    const at = ahead.findIndex(({ id }) => id === data.hurry);
    if (at >= 0) onScreen.push(...ahead.splice(at, 1).map((request) => ({ ...request, ahead: false })));
    return;
  }
  // Only the newest light is wanted, as on going quickly through stories.
  if (data.kind === "light") {
    for (const { id } of onScreen.filter(({ kind }) => kind === "light")) postMessage({ id, error: "Another light was asked for since." } satisfies DifferFailure);
    onScreen.splice(0, onScreen.length, ...onScreen.filter(({ kind }) => kind !== "light"));
  }
  (data.ahead ? ahead : onScreen).push(data);
  if (!working) void work();
});
