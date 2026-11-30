// Numbers for what a box of pixels holds, so the differ can match rows and blocks by number. A hash only
// finds candidates, which are then compared pixel for pixel, so two boxes get the same number exactly
// when their pixels match. A collision costs a comparison and never changes what matches.
import type { RawImage } from "selfie-store";
import type { BoundingBox } from "../api.ts";

interface Seen {
  readonly image: RawImage;
  readonly box: BoundingBox;
  readonly id: number;
}

export const rowOf = ({ pixels, width }: RawImage, { x, width: columns }: BoundingBox, y: number) =>
  pixels.subarray((y * width + x) * 3, (y * width + x + columns) * 3);

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  // Four bytes a step, which is half the time of one.
  const whole = a.length & ~3;
  let i = 0;
  for (; i < whole; i += 4) if ((a[i]! ^ b[i]!) | (a[i + 1]! ^ b[i + 1]!) | (a[i + 2]! ^ b[i + 2]!) | (a[i + 3]! ^ b[i + 3]!)) return false;
  for (; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameContent(a: RawImage, aBox: BoundingBox, b: RawImage, bBox: BoundingBox): boolean {
  if (aBox.width !== bBox.width || aBox.height !== bBox.height) return false;
  for (let row = 0; row < aBox.height; row++) if (!bytesEqual(rowOf(a, aBox, aBox.y + row), rowOf(b, bBox, bBox.y + row))) return false;
  return true;
}

/** MurmurHash3's 32-bit mixing, four bytes at a time, over the box's size and then its rows. */
export function hashOf(image: RawImage, box: BoundingBox): number {
  let hash = mix(mix(0, box.width), box.height);
  for (let y = box.y; y < box.y + box.height; y++) {
    const row = rowOf(image, box, y);
    const whole = row.length & ~3;
    let i = 0;
    for (; i < whole; i += 4) hash = mix(hash, row[i]! | (row[i + 1]! << 8) | (row[i + 2]! << 16) | (row[i + 3]! << 24));
    let tail = 0;
    for (let shift = 0; i < row.length; i++, shift += 8) tail |= row[i]! << shift;
    hash = mix(hash, tail);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
}

function mix(hash: number, word: number): number {
  let k = Math.imul(word, 0xcc9e2d51);
  k = (k << 15) | (k >>> 17);
  hash ^= Math.imul(k, 0x1b873593);
  hash = (hash << 13) | (hash >>> 19);
  return (Math.imul(hash, 5) + 0xe6546b64) | 0;
}

/** Gives each distinct content it's shown a number, the same for the same pixels in any image or place. */
export class ContentIds {
  private readonly byHash = new Map<number, Seen[]>();
  private next = 0;

  idOf(image: RawImage, box: BoundingBox): number {
    const hash = hashOf(image, box);
    const seen = this.byHash.get(hash);
    const match = seen?.find((candidate) => sameContent(candidate.image, candidate.box, image, box));
    if (match !== undefined) return match.id;
    const id = this.next++;
    if (seen === undefined) this.byHash.set(hash, [{ image, box, id }]);
    else seen.push({ image, box, id });
    return id;
  }
}
