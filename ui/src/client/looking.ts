// Where an image is on screen: all of it, folded into columns if it's long, or one place on it from closer.
// Pure, so a test needs no browser.

export type Size = { readonly width: number; readonly height: number };

/** All of it, or from closer, centered on a place on it. */
export type Look = { readonly kind: "all" } | { readonly kind: "closer"; readonly x: number; readonly y: number };
export const ALL: Look = { kind: "all" };

export interface Camera {
  /** CSS pixels per image pixel. */
  readonly scale: number;
  /** Where the image's top left corner is in the room. */
  readonly left: number;
  readonly top: number;
  readonly columns: number;
}

/** Between a folded page's columns, in image pixels. */
export const GUTTER = 24;
/** Around the image, which has strips along it. */
export const PAD = 12;
const MOST_COLUMNS = 12;
/** A page is only folded if it'd be small whole, and folding shows it a good deal larger. */
const SMALL = 0.6;
const WORTH_FOLDING = 1.3;
/** How much larger than its actual size an image that's already at it gets. */
const LARGER = 3;

const fitted = ({ width, height }: Size, room: Size, actual: number) => Math.min(actual, room.width / width, room.height / height);
const foldedSize = ({ width, height }: Size, columns: number): Size => ({ width: columns * (width + GUTTER) - GUTTER, height: Math.ceil(height / columns) });

/** As many columns as show it largest. */
function columnsFor(size: Size, room: Size, actual: number): number {
  let [best, most] = [1, 0];
  for (let columns = 1; columns <= MOST_COLUMNS; columns++) {
    const scale = fitted(foldedSize(size, columns), room, actual);
    if (scale > most * 1.02) [best, most] = [columns, scale];
  }
  return best;
}

const within = (at: number, length: number, room: number) => Math.round(length <= room ? (room - length) / 2 : Math.min(PAD, Math.max(room - PAD - length, at)));

/** `actual` is the scale at which an image is the size its page really was. */
export function cameraFor(size: Size, room: Size, actual: number, look: Look): Camera {
  const inner = { width: Math.max(1, room.width - 2 * PAD), height: Math.max(1, room.height - 2 * PAD) };
  const whole = fitted(size, inner, actual);
  if (look.kind === "all") {
    let [columns, scale] = [1, whole];
    if (whole < SMALL * actual) {
      const many = columnsFor(size, inner, actual);
      const folded = fitted(foldedSize(size, many), inner, actual);
      if (folded > whole * WORTH_FOLDING) [columns, scale] = [many, folded];
    }
    const { width, height } = foldedSize(size, columns);
    return { columns, scale, left: Math.round((room.width - width * scale) / 2), top: Math.round((room.height - height * scale) / 2) };
  }
  // A page that's too tall fills the width. Anything else goes to its actual size, or past it if it's there already.
  const full = Math.min(actual, inner.width / size.width);
  const scale = full > whole * 1.15 ? full : whole < actual * 0.995 ? actual : LARGER * actual;
  return {
    columns: 1,
    scale,
    left: within(room.width / 2 - look.x * scale, size.width * scale, room.width),
    top: within(room.height / 2 - look.y * scale, size.height * scale, room.height),
  };
}

/** The nearest place that can really be centered, so scrolling back from an edge answers at once. */
export function settledAt({ width, height }: Size, room: Size, scale: number, x: number, y: number): Extract<Look, { readonly kind: "closer" }> {
  const settled = (at: number, length: number, space: number) => {
    const half = (space / 2 - PAD) / scale;
    return half * 2 >= length ? length / 2 : Math.min(length - half, Math.max(half, at));
  };
  return { kind: "closer", x: settled(x, width, room.width), y: settled(y, height, room.height) };
}

/** A scale in words, where 1 is the size the page really was. */
export const scaleWords = (scale: number) => (Math.abs(scale - 1) < 0.005 ? "1:1" : scale < 1 ? `${Math.round(scale * 100)}%` : `${Math.round(scale * 10) / 10}×`);
