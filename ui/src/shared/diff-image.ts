// How a diff image is drawn, for the differ that draws one, and a page that redraws part of one.
import type { RawImage } from "selfie-store";
import type { BoundingBox, HunkKind } from "./api.ts";

// An unchanged pixel fades into gray from this level to white, so the page stays readable
// behind the highlight and no color in it can be mistaken for one.
const FADED_FLOOR = 190;

type Color = readonly [number, number, number];

const COLORS: Readonly<Record<HunkKind, Color>> = { changed: [255, 0, 80], moved: [9, 105, 218], spacing: [255, 214, 102] };

// A diff's mask, a byte per pixel of the current image, is `docs/specs/cli.md` → Review's: the low two
// bits are the color painted solid, and above them is how many times the moved tint lies over that.

/** A mask's low two bits for a pixel painted solid in this kind's color. 0 is none, so it's faded. */
export const PAINTED: Readonly<Record<HunkKind, number>> = { changed: 1, moved: 2, spacing: 3 };
/** Added to a mask's byte for each time the moved tint lies over it. */
export const TINTED = 4;
const SOLID = 3;
const SOLID_COLORS: (Color | undefined)[] = [];
for (const kind of Object.keys(PAINTED) as HunkKind[]) SOLID_COLORS[PAINTED[kind]] = COLORS[kind];

/** What didn't change, at any stride. */
export function fade(from: ArrayLike<number>, out: { [index: number]: number }, at: number): void {
  const luma = (from[at]! * 77 + from[at + 1]! * 150 + from[at + 2]! * 29) >> 8;
  const faded = FADED_FLOOR + ((luma * (255 - FADED_FLOOR)) >> 8);
  out[at] = faded;
  out[at + 1] = faded;
  out[at + 2] = faded;
}

/** The current image faded, with what changed highlighted, what moved tinted, and spacing marked, as its mask says. */
export function paintDiff(current: RawImage, mask: Uint8Array): RawImage {
  const { width, height, pixels } = current;
  const out = new Uint8Array(pixels.length);
  for (let at = 0; at < pixels.length; at += 3) fade(pixels, out, at);
  // Most of a mask is 0, so it's read four bytes at a time where it can be, skipping any that are.
  const whole = mask.byteOffset % 4 === 0 ? mask.length & ~3 : 0;
  const words = new Uint32Array(mask.buffer, mask.byteOffset, whole >> 2);
  for (let word = 0; word < words.length; word++) {
    if (words[word] !== 0) for (let pixel = word * 4; pixel < word * 4 + 4; pixel++) paintPixel(out, pixel * 3, mask[pixel]!);
  }
  for (let pixel = whole; pixel < mask.length; pixel++) paintPixel(out, pixel * 3, mask[pixel]!);
  return { width, height, pixels: out };
}

function paintPixel(out: Uint8Array, at: number, painted: number): void {
  const solid = SOLID_COLORS[painted & SOLID];
  if (solid !== undefined) {
    out[at] = solid[0];
    out[at + 1] = solid[1];
    out[at + 2] = solid[2];
  }
  // Over what's faded, so what moved stays readable.
  const [red, green, blue] = COLORS.moved;
  for (let tints = painted >> 2; tints > 0; tints--) {
    out[at] = (out[at]! * 3 + red) >> 2;
    out[at + 1] = (out[at + 1]! * 3 + green) >> 2;
    out[at + 2] = (out[at + 2]! * 3 + blue) >> 2;
  }
}

/** The row marking where something was only taken away, for a hunk at this box of the current image. */
export const seamOf = ({ x, y, width }: BoundingBox, image: { readonly width: number; readonly height: number }): BoundingBox => ({
  x: width === 0 ? 0 : x,
  y: Math.min(y, image.height - 1),
  width: width === 0 ? image.width : width,
  height: 1,
});
