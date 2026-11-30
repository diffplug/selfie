// What's derived from two images, worked out where images can be decoded, and kept so nobody works it
// out twice. Named by both hashes and a tag, so anything that compares those two images shares it.
// The store never reads what it keeps: see `docs/specs/store.md` -> Derived blobs.
import type { Blobs } from "./blob.ts";
import { mapConcurrently } from "./chunks.ts";
import { assertImageHash } from "./image-hash.ts";

const statsKey = (current: string, golden: string) => `diffs/${current}/${golden}.json`;
const imageKey = (current: string, golden: string) => `diffs/${current}/${golden}.png`;

/** A Worker holds at most six connections open at once, R2's among them, so more would only wait. */
const BLOBS_AT_ONCE = 6;

const DERIVED_TAG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MAX_TAG_LENGTH = 32;

/** Whether this names a kind of derived blob, and its version, as `diff-1` does. */
export const isDerivedTag = (tag: string): boolean => tag.length <= MAX_TAG_LENGTH && DERIVED_TAG.test(tag);

/** Two images, by hash. */
export interface ImagePair {
  readonly current: string;
  readonly golden: string;
}

function derivedKey({ current, golden }: ImagePair, tag: string): string {
  assertImageHash(current);
  assertImageHash(golden);
  if (!isDerivedTag(tag)) throw new RangeError(`Invalid derived tag: ${JSON.stringify(tag)}`);
  return `derived/${current}/${golden}/${tag}`;
}

export class StoredDiffs {
  readonly #blob: Blobs;

  constructor(blob: Blobs) {
    this.#blob = blob;
  }

  /** Keeps the bytes as they're given, which every caller makes the same way for a pair and a tag. */
  async putDerived(pair: ImagePair, tag: string, bytes: Uint8Array): Promise<void> {
    await this.#blob.put(derivedKey(pair, tag), bytes);
  }

  async hasDerived(pair: ImagePair, tag: string): Promise<boolean> {
    return this.#blob.has(derivedKey(pair, tag));
  }

  /** Whether each pair has one, in order. */
  async hasDerivedOf(pairs: readonly ImagePair[], tag: string): Promise<boolean[]> {
    const keys = pairs.map((pair) => derivedKey(pair, tag));
    return mapConcurrently(keys, BLOBS_AT_ONCE, (key) => this.#blob.has(key));
  }

  /** The bytes as they were kept, or null. */
  async derived(pair: ImagePair, tag: string): Promise<Uint8Array | null> {
    return this.#blob.get(derivedKey(pair, tag));
  }

  /** Each pair's, in order, or null for one not held. */
  async derivedOf(pairs: readonly ImagePair[], tag: string): Promise<(Uint8Array | null)[]> {
    const keys = pairs.map((pair) => derivedKey(pair, tag));
    return mapConcurrently(keys, BLOBS_AT_ONCE, (key) => this.#blob.get(key));
  }

  /** Before its stats, which say that both are here. */
  async putImage(current: string, golden: string, png: Uint8Array): Promise<void> {
    assertImageHash(current);
    assertImageHash(golden);
    await this.#blob.put(imageKey(current, golden), png);
  }

  async putStats(current: string, golden: string, statsJson: string): Promise<void> {
    assertImageHash(current);
    assertImageHash(golden);
    await this.#blob.put(statsKey(current, golden), new TextEncoder().encode(statsJson));
  }

  async has(current: string, golden: string): Promise<boolean> {
    assertImageHash(current);
    assertImageHash(golden);
    return this.#blob.has(statsKey(current, golden));
  }

  /** The stats as they were sent, or null. */
  async stats(current: string, golden: string): Promise<string | null> {
    const bytes = await this.#blob.get(statsKey(current, golden));
    return bytes === null ? null : new TextDecoder().decode(bytes);
  }

  async image(current: string, golden: string): Promise<Uint8Array | null> {
    return this.#blob.get(imageKey(current, golden));
  }
}
