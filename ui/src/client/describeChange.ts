// A change in words, from the differ's numbers alone, in place of a list of its hunks.
import type { BoundingBox, PixelDiff } from "../shared/api.ts";
import type { Lineup } from "../shared/lineup.ts";
import { plural } from "../shared/plural.ts";
import type { Size } from "./looking.ts";

const areaOf = ({ width, height }: Size) => width * height;

function placeWords({ x, y, width, height }: BoundingBox, whole: Size): string {
  const third = (at: number, of: number) => Math.min(2, Math.floor((at / of) * 3));
  const across = ["left", "middle", "right"][third(x + width / 2, whole.width)]!;
  const down = ["top", "middle", "bottom"][third(y + height / 2, whole.height)]!;
  if (down === "middle") return across === "middle" ? "in the middle" : `at the ${across}`;
  return across === "middle" ? `at the ${down}` : `at the ${down} ${across}`;
}

/** Changes covering more of an image than this aren't worth placing. */
const MOST = 0.6;
/** Below this, a difference in a channel can't be seen without help. */
const FAINT = 16;
/** Fewer changed pixels than this are easy to miss. */
const TINY = 64;

export interface ChangeWords {
  readonly headline: string;
  readonly details: string;
  readonly stats: string;
}

export function describeChange({ golden, current, hunks, changedPixels, movedPixels, spacingPixels, maxChannelDelta, totalPixels }: PixelDiff, lineup: Lineup): ChangeWords {
  if (hunks.length === 0) return { headline: "Nothing here differs", details: "", stats: "" };
  // Lined up, so what only shifted isn't counted as a place that changed.
  const places = lineup.changes.map(({ at }) => at);
  const most = places.reduce((sum, at) => sum + areaOf(at), 0) > MOST * areaOf(lineup);
  const [first] = places;
  const headline =
    changedPixels === 0
      ? spacingPixels === 0 && movedPixels > 0 ? "Something moved, and nothing else changed" : movedPixels > 0 ? "Only where things are changed" : "Only spacing changed"
      : most
        ? "Most of this image changed"
        : first !== undefined && places.length === 1
          ? `One place changed, ${placeWords(first, lineup)}`
          : `${plural(places.length, "place")} changed`;
  const details: string[] = [];
  if (!most && first !== undefined) {
    const largest = places.reduce((best, at) => (areaOf(at) > areaOf(best) ? at : best));
    const size = `${largest.width}×${largest.height}`;
    details.push(places.length === 1 ? `It's ${size}.` : `The largest is ${size}, ${placeWords(largest, lineup)}.`);
  }
  const shifts = lineup.bands.filter(({ goldenRows, currentRows }) => goldenRows !== currentRows);
  const [taller, wider] = [current.height - golden.height, current.width - golden.width];
  if (wider !== 0) details.push(`The image is ${Math.abs(wider).toLocaleString()}px ${wider > 0 ? "wider" : "narrower"}.`);
  if (taller !== 0) {
    const [only] = shifts;
    const rest = shifts.length === 1 && only !== undefined && only.goldenY + only.goldenRows < golden.height;
    details.push(`The image is ${Math.abs(taller).toLocaleString()}px ${taller > 0 ? "taller" : "shorter"}${rest ? ", and what's below the change only shifted" : ""}.`);
  } else if (shifts.length > 0) details.push("Some of it only shifted up or down.");
  if (maxChannelDelta > 0 && maxChannelDelta <= FAINT) details.push(`It's too faint to see: at most ${maxChannelDelta} of 255 in any channel.`);
  else if (changedPixels > 0 && changedPixels <= TINY) details.push("It's tiny, so it's easy to miss.");
  const share = (changedPixels / totalPixels) * 100;
  const stats = [
    changedPixels > 0 && `${plural(changedPixels, "pixel")} changed, ${share < 0.01 ? "under 0.01" : share.toFixed(share < 1 ? 2 : 0)}%`,
    movedPixels > 0 && `${movedPixels.toLocaleString()} moved`,
    spacingPixels > 0 && `${spacingPixels.toLocaleString()} spacing`,
  ].filter((each) => each !== false);
  return { headline, details: details.join(" "), stats: stats.join(", ") };
}
