// The differ: what two images' differences are, from the two images alone. Plain TypeScript with no
// Node or DOM, so the same code runs in Node, a browser's Web Worker, and a Worker.
import type { RawImage } from "selfie-store";
import type { BoundingBox, BoxPair, ChangedHunk, PixelDiff } from "../api.ts";
import { PAINTED, TINTED } from "../diff-image.ts";
import { explainHunks, forEachUnexplained } from "./explain.ts";
import { findHunks } from "./hunks.ts";

export { findHunks } from "./hunks.ts";

function tintBox(mask: Uint8Array, imageWidth: number, { x, y, width, height }: BoundingBox): void {
  for (let row = y; row < y + height; row++) {
    for (let column = x; column < x + width; column++) mask[row * imageWidth + column]! += TINTED;
  }
}

/**
 * Compares two images: their hunks, what kind of difference each is, and a mask of the current image
 * saying which pixels changed, moved, or are spacing, which `paintDiff` draws. See `explainHunks` for
 * how each is told apart.
 */
export const diffImages = (current: RawImage, golden: RawImage) => describeHunks(current, golden, findHunks(current, golden));

/** `diffImages` with its hunks already found, which must be everywhere the two images differ. */
export function describeHunks(current: RawImage, golden: RawImage, found: readonly BoxPair[]): { readonly diff: PixelDiff; readonly mask: Uint8Array } {
  const { width, height } = current;
  const mask = new Uint8Array(width * height);

  let maxChannelDelta = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let firstChanged: { x: number; y: number } | null = null;
  const mark = (x: number, y: number) => {
    if (firstChanged === null || y < firstChanged.y || (y === firstChanged.y && x < firstChanged.x)) firstChanged = { x, y };
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  const explanations = explainHunks(current, golden, found);
  let changedPixels = 0;
  let movedPixels = 0;
  let spacingPixels = 0;
  const hunks = found.map((hunk, index): ChangedHunk => {
    const { current: here, golden: there } = hunk;
    const explanation = explanations[index]!;
    const { moved, movedOut, goldenOnly, spacing, goldenSpacingRows, kind } = explanation;

    for (const { current: block } of moved) {
      movedPixels += block.width * block.height;
      tintBox(mask, width, block);
    }
    for (const left of movedOut) tintBox(mask, width, left);
    for (const y of spacing) mask.fill(PAINTED.spacing, y * width + here.x, y * width + here.x + here.width);
    forEachUnexplained(current, here, explanation, (x, y, wanted, actual) => {
      if (wanted >= 0) {
        const delta = Math.max(Math.abs((wanted >> 16) - (actual >> 16)), Math.abs(((wanted >> 8) & 255) - ((actual >> 8) & 255)), Math.abs((wanted & 255) - (actual & 255)));
        if (delta > maxChannelDelta) maxChannelDelta = delta;
      }
      mark(x, y);
      mask[y * width + x] = PAINTED.changed;
    });

    spacingPixels += spacing.size * here.width + goldenSpacingRows * there.width;
    changedPixels += explanation.changedPixels;
    if (explanation.changedPixels === goldenOnly && moved.length === 0 && (kind !== "spacing" || goldenSpacingRows > 0)) {
      // Nothing here is different, since something was only taken away, so mark the seam it left: one row
      // where it was, across the whole image if the hunk has no width here.
      const seamY = Math.min(here.y, height - 1);
      const [seamX, seamWidth] = here.width === 0 ? [0, width] : [here.x, here.width];
      if (kind === "changed") for (let x = seamX; x < seamX + seamWidth; x++) mark(x, seamY);
      mask.fill(PAINTED[kind], seamY * width + seamX, seamY * width + seamX + seamWidth);
    }
    return { ...hunk, kind, changedPixels: explanation.changedPixels, moved };
  });

  // With nothing really changed, the box is what a person should look at: what moved or grew.
  if (firstChanged === null) {
    for (const { current: here } of hunks) {
      mark(here.x, Math.min(here.y, height - 1));
      mark(here.x + Math.max(here.width, 1) - 1, Math.min(here.y + Math.max(here.height, 1) - 1, height - 1));
    }
  }

  return {
    diff: {
      current: { width, height },
      golden: { width: golden.width, height: golden.height },
      hunks,
      changedPixels,
      movedPixels,
      spacingPixels,
      totalPixels: Math.max(width * height, golden.width * golden.height),
      boundingBox: firstChanged === null ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
      firstChanged,
      maxChannelDelta,
    },
    mask,
  };
}
