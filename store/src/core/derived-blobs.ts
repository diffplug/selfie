// What's derived from two images, worked out where images can be decoded, and kept so nobody works it
// out twice. Named by both hashes and a tag, so anything that compares those two images shares it.
// The store never reads what it keeps: see `docs/specs/store.md` -> Derived blobs.
import type { Blobs } from "./blob.ts";
import { mapConcurrently } from "./chunks.ts";
import { assertImageHash } from "./image-hash.ts";
import type { Usage } from "./usage.ts";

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

export class DerivedBlobs {
  readonly #blob: Blobs;
  readonly #usage: Usage | undefined;

  /** Given a `usage`, it counts what it's put. */
  constructor(blob: Blobs, usage?: Usage) {
    this.#blob = blob;
    this.#usage = usage;
  }

  /** Keeps the bytes as they're given, which every caller makes the same way for a pair and a tag. */
  async put(pair: ImagePair, tag: string, bytes: Uint8Array): Promise<void> {
    const key = derivedKey(pair, tag);
    // Counted first, so none is ever kept uncounted.
    if (this.#usage !== undefined && !(await this.#blob.has(key))) await this.#usage.addFile(bytes.length);
    await this.#blob.put(key, bytes);
  }

  async has(pair: ImagePair, tag: string): Promise<boolean> {
    return this.#blob.has(derivedKey(pair, tag));
  }

  /** Whether each pair has one, in order. */
  async hasEach(pairs: readonly ImagePair[], tag: string): Promise<boolean[]> {
    const keys = pairs.map((pair) => derivedKey(pair, tag));
    return mapConcurrently(keys, BLOBS_AT_ONCE, (key) => this.#blob.has(key));
  }

  /** The bytes as they were kept, or null. */
  async get(pair: ImagePair, tag: string): Promise<Uint8Array | null> {
    return this.#blob.get(derivedKey(pair, tag));
  }

  /** Each pair's, in order, or null for one not held. */
  async getEach(pairs: readonly ImagePair[], tag: string): Promise<(Uint8Array | null)[]> {
    const keys = pairs.map((pair) => derivedKey(pair, tag));
    return mapConcurrently(keys, BLOBS_AT_ONCE, (key) => this.#blob.get(key));
  }
}
