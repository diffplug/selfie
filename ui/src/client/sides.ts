// The images a story has to look at, and what's compared with what.
import type { RenderRow } from "../shared/api.ts";
import { imageUrl } from "./api.ts";

export type Layer = "current" | "golden" | "noted";
export const LAYER_WORDS: Readonly<Record<Layer, string>> = { current: "Current", golden: "Golden", noted: "When noted" };

export interface Shown {
  readonly layer: Layer;
  readonly src: string;
  readonly hash: string;
  readonly words: string;
  /** Whether a box on this says where in `hash` it is, which it doesn't once a golden's been redrawn. */
  readonly boxable: boolean;
}

export interface Images {
  /** The story's own: its image here, or with none, its golden. */
  readonly own: Shown | null;
  /** What that can be set beside, what it's compared with first. */
  readonly others: readonly Shown[];
}

const shownOf = (layer: Layer, hash: string): Shown => ({ layer, src: imageUrl(hash), hash, words: LAYER_WORDS[layer], boxable: true });

/** `noted` is the image its newest note is on, and `patched` its golden with accepted crosscuts drawn on it. */
export function imagesOf({ imageHash, goldenHash }: RenderRow, noted: string | null, patched: string | null = null): Images {
  const golden = goldenHash === null ? null : patched === null ? shownOf("golden", goldenHash) : { ...shownOf("golden", goldenHash), src: patched, words: "Golden with crosscuts", boxable: false };
  const own = imageHash === null ? golden : shownOf("current", imageHash);
  // The same image twice is still one image to look at, as an unchanged story's are.
  const others = imageHash !== null && golden !== null && goldenHash !== imageHash ? [golden] : [];
  if (noted !== null && noted !== imageHash && noted !== goldenHash) others.push(shownOf("noted", noted));
  return own === null ? { own: others[0] ?? null, others: [] } : { own, others };
}
