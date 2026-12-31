// What the top bar's strip shows of a list of stories: a square each, or a line over all of them. Pure, so a test needs no browser.
import { isApproved, isDecidable } from "selfie-store";
import type { RenderRow } from "../shared/api.ts";

/** How a story stands with whoever's reviewing: `none` is one that asks nothing of them, unchanged or not rendered. */
export type Standing = "undecided" | "approved" | "rejected" | "failed" | "none";

export function standingOf(story: string, render: Pick<RenderRow, "state" | "decision"> | null, rejected: ReadonlySet<string>): Standing {
  if (render === null) return "none";
  if (render.state === "failed") return "failed";
  if (!isDecidable(render.state)) return "none";
  return rejected.has(story) ? "rejected" : isApproved(render) ? "approved" : "undecided";
}

/** Sizes in CSS pixels, which `styles.css` reads as `--square`, `--square-gap`, and `--strip-button`, so what's drawn is what's counted on. */
export const SQUARE = 22;
export const SQUARE_GAP = 3;
/** A button beside the squares, and the gap between. */
export const BUTTON = 28;
/** The fewest squares shown, if there are that many stories. */
export const LEAST_SQUARES = 5;

/** What a pixel over several stories says: whichever of them most needs someone, so green is only ever over ones that need nobody. */
const LOUDEST: readonly Standing[] = ["rejected", "failed", "undecided", "approved", "none"];

export interface Run {
  readonly standing: Standing;
  readonly from: number;
  readonly to: number;
}

/** What each pixel of a line over these stories says, as runs of pixels that say the same. */
export function lineOf(standings: readonly Standing[], width: number): readonly Run[] {
  const runs: { standing: Standing; from: number; to: number }[] = [];
  if (standings.length === 0) return runs;
  for (let x = 0; x < width; x++) {
    const from = Math.floor((x * standings.length) / width);
    const to = Math.max(from + 1, Math.ceil(((x + 1) * standings.length) / width));
    const under = new Set(standings.slice(from, to));
    const standing = LOUDEST.find((each) => under.has(each))!;
    const last = runs.at(-1);
    if (last?.standing === standing) last.to = x + 1;
    else runs.push({ standing, from: x, to: x + 1 });
  }
  return runs;
}

/** Which of `total` stories `count` squares show, from and up to, with the one at `at` in the middle except near either end. */
export function windowAround(at: number, count: number, total: number): readonly [number, number] {
  const size = Math.min(count, total);
  const start = Math.min(Math.max(0, at - Math.floor(size / 2)), total - size);
  return [start, start + size];
}
