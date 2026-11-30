import type { ImagePair, RawImage, StoredDiffs } from "selfie-store";
import type { PixelDiff } from "selfie-ui/app";
import { DIFF_TAG, readRecord, recordOf, recordText, type DiffRecord } from "selfie-ui/derived";
import { paintDiff } from "selfie-ui/diff-image";
import { diffImages } from "selfie-ui/differ";
import { encodePng } from "./png.ts";

export type { BoundingBox, PixelDiff } from "selfie-ui/app";

/** Two stored images compared: what `selfie review` exports, and what the review UI serves. */
export async function diffToPng(current: RawImage, golden: RawImage): Promise<{ readonly diff: PixelDiff; readonly png: Uint8Array }> {
  const { diff, mask } = diffImages(current, golden);
  return { diff, png: await encodePng(paintDiff(current, mask)) };
}

/** A record, and the text it's kept and sent as. */
export interface KeptRecord {
  readonly record: DiffRecord;
  readonly text: string;
}

/**
 * A pair's record: the one this store keeps, if it can read it, or else one worked out from both
 * images, which it then keeps. `diff` is the differ's, if it already ran for its mask, so it doesn't
 * run twice. See `docs/specs/system.md` -> Diffs and grouping.
 */
export async function keptRecord(diffs: StoredDiffs, pair: ImagePair, images: () => Promise<{ readonly current: RawImage; readonly golden: RawImage }>, diff?: PixelDiff): Promise<KeptRecord> {
  const held = await diffs.derived(pair, DIFF_TAG);
  if (held !== null) {
    const text = new TextDecoder().decode(held);
    const record = readRecord(text);
    if (record !== null) return { record, text };
  }
  const { current, golden } = await images();
  const record = await recordOf(current, golden, diff);
  const text = recordText(record);
  await diffs.putDerived(pair, DIFF_TAG, new TextEncoder().encode(text));
  return { record, text };
}
