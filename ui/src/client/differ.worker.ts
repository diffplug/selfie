// The differ, off the page's own thread: decodes a pair, diffs it, and makes its record or draws its
// highlight, so a tall image never holds up scrolling or a keystroke. Uses nothing only a page has.
import type { RawImage } from "selfie-store";
import type { BoundingBox, PixelDiff } from "../shared/api.ts";
import { recordOf, type DiffRecord } from "../shared/derived.ts";
import { paintDiff } from "../shared/diff-image.ts";
import { diffImages } from "../shared/differ/diff.ts";
import { pixelsOf, STRIP_ROWS } from "./pixels.ts";
import { RequestError } from "./request-error.ts";

interface Fetched {
  readonly url: string;
  readonly hash: string;
}

/** A pair's record, or its highlight, with boxes of the current image to draw as unchanged, since they're no longer a difference. */
export type Wanted = { readonly kind: "record" } | { readonly kind: "highlight"; readonly settled: readonly BoundingBox[] };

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

export type DifferReply = { readonly id: number; readonly record: DiffRecord } | { readonly id: number; readonly highlight: Blob } | DifferFailure;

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

/** What's settled is no longer a difference, so it's drawn as what didn't change. */
function cleared(mask: Uint8Array, width: number, settled: readonly BoundingBox[]): Uint8Array {
  if (settled.length === 0) return mask;
  const left = mask.slice();
  for (const { x, y, width: across, height } of settled) {
    for (let row = y; row < y + height; row++) left.fill(0, row * width + x, row * width + x + across);
  }
  return left;
}

interface Diffed {
  readonly pair: string;
  readonly current: RawImage;
  readonly diff: PixelDiff;
  readonly mask: Uint8Array;
}

/**
 * The last pair diffed on screen, since its highlight usually comes right after its record, and redrawing it with
 * accepted crosscuts right after its own highlight. Without the golden, which nothing paints. A record asked for ahead
 * isn't kept, since no highlight follows most of them.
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
  if (!request.ahead) last = { pair: pairOf(request), current, diff, mask };
  return recordOf(current, golden, diff);
}

async function highlightAnswer(request: DifferRequest, settled: readonly BoundingBox[]): Promise<Blob> {
  if (last?.pair !== pairOf(request)) {
    const [current, golden] = await decodedPair(request);
    last = { pair: pairOf(request), current, ...diffImages(current, golden) };
  }
  const { current, mask } = last;
  return highlightOf(current, cleared(mask, current.width, settled));
}

const answer = async (request: DifferRequest): Promise<DifferReply> =>
  request.kind === "record" ? { id: request.id, record: await recordAnswer(request) } : { id: request.id, highlight: await highlightAnswer(request, request.settled) };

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
      postMessage(await answer(request));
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
  (data.ahead ? ahead : onScreen).push(data);
  if (!working) void work();
});
