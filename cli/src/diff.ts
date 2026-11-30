import type { RawImage } from "selfie-store";
import type { PixelDiff } from "selfie-ui/app";
import { paintDiff } from "selfie-ui/diff-image";
import { diffImages } from "selfie-ui/differ";
import { encodePng } from "./png.ts";

export type { BoundingBox, PixelDiff } from "selfie-ui/app";

/** Two stored images compared: what `selfie review` exports, and what the review UI serves. */
export async function diffToPng(current: RawImage, golden: RawImage): Promise<{ readonly diff: PixelDiff; readonly png: Uint8Array }> {
  const { diff, mask } = diffImages(current, golden);
  return { diff, png: await encodePng(paintDiff(current, mask)) };
}
