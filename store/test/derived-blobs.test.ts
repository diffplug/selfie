// What's derived from a pair of images, kept by both hashes and a tag, and never read by the store.
// See docs/specs/store.md -> Derived blobs.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Blobs, isDerivedTag, DerivedBlobs, type BlobStorage } from "../src/core/index.ts";
import { createTempStore } from "./support/temp-store.ts";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const text = (value: string) => new TextEncoder().encode(value);

describe("DerivedBlobs", () => {
  let temp: Awaited<ReturnType<typeof createTempStore>>;
  let derived: DerivedBlobs;

  beforeEach(async () => {
    temp = await createTempStore();
    derived = new DerivedBlobs(temp.blob);
  });
  afterEach(() => temp.destroy());

  it("keeps the bytes as given, by both hashes and the tag, and nothing for another tag or order", async () => {
    await derived.put({ current: A, golden: B }, "diff-1", text("not even JSON"));
    expect(await derived.get({ current: A, golden: B }, "diff-1")).toEqual(text("not even JSON"));
    expect(await derived.has({ current: A, golden: B }, "diff-1")).toBe(true);
    expect(await derived.has({ current: A, golden: B }, "diff-2")).toBe(false);
    expect(await derived.has({ current: B, golden: A }, "diff-1")).toBe(false);
    expect(await derived.get({ current: B, golden: A }, "diff-1")).toBeNull();
  });

  it("reads many at once, in the order asked, with null for one not held", async () => {
    await derived.put({ current: A, golden: B }, "diff-1", text("ab"));
    await derived.put({ current: C, golden: A }, "diff-1", text("ca"));
    const read = await derived.getEach([{ current: C, golden: A }, { current: B, golden: C }, { current: A, golden: B }], "diff-1");
    expect(read).toEqual([text("ca"), null, text("ab")]);
    expect(await derived.hasEach([{ current: B, golden: C }, { current: A, golden: B }], "diff-1")).toEqual([false, true]);
  });

  it("refuses a tag that isn't one, and a hash that isn't one, before any blob is touched", async () => {
    const touched: string[] = [];
    const watched: BlobStorage = {
      put: async (key) => void touched.push(key),
      get: async (key) => (touched.push(key), null),
      has: async (key) => (touched.push(key), false),
    };
    const strict = new DerivedBlobs(new Blobs(watched));
    for (const tag of ["", "Diff-1", "diff_1", "diff/1", "-diff", "diff-", "x".repeat(33)]) {
      expect(isDerivedTag(tag)).toBe(false);
      await expect(strict.put({ current: A, golden: B }, tag, text("x"))).rejects.toThrow(RangeError);
    }
    await expect(strict.getEach([{ current: A, golden: "nope" }], "diff-1")).rejects.toThrow(RangeError);
    expect(touched).toEqual([]);
    await strict.has({ current: A, golden: B }, "diff-1");
    expect(touched).toEqual([`derived/${A}/${B}/diff-1`]);
  });
});
