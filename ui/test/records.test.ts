import { afterEach, describe, expect, test, vi } from "vitest";
import type { ImagePair } from "selfie-store";
import type { HeldDerived } from "../src/shared/api.ts";
import { DIFF_TAG, recordText, type DiffRecord } from "../src/shared/derived.ts";
import { fetchDerived, RequestError } from "../src/client/api.ts";
import { recordsFrom, type RecordSources } from "../src/client/records.ts";

const pair = (n: number): ImagePair => ({ current: n.toString(16).padStart(64, "a"), golden: n.toString(16).padStart(64, "b") });

/** A record whose `changedPixels` says which pair it's of, and who made it. */
const recordFor = (n: number, by: "server" | "browser"): DiffRecord => ({
  differ: 1,
  keys: [],
  diff: {
    current: { width: 1, height: 1 },
    golden: { width: 1, height: 1 },
    hunks: [],
    changedPixels: by === "server" ? n : 1_000 + n,
    movedPixels: 0,
    spacingPixels: 0,
    totalPixels: 1,
    boundingBox: null,
    firstChanged: null,
    maxChannelDelta: 0,
  },
});

/** A server holding these pairs' records as text, and a browser that works out any other. */
function sources(held: Readonly<Record<number, string>>, overrides: Partial<RecordSources> = {}) {
  const reads: (readonly ImagePair[])[] = [];
  const computed: { readonly pair: ImagePair; readonly ahead: boolean }[] = [];
  const kept: { readonly pair: ImagePair; readonly text: string }[] = [];
  const hurried: ImagePair[] = [];
  const numberOf = ({ current }: ImagePair) => Number.parseInt(current.replace(/^a+/, ""), 16);
  const given: RecordSources = {
    read: async (pairs) => {
      reads.push(pairs);
      return pairs.flatMap((one): HeldDerived[] => (held[numberOf(one)] === undefined ? [] : [{ ...one, text: held[numberOf(one)]! }]));
    },
    compute: async (one, ahead) => {
      computed.push({ pair: one, ahead });
      return recordFor(numberOf(one), "browser");
    },
    hurry: (one) => void hurried.push(one),
    keep: async (one, text) => void kept.push({ pair: one, text }),
    ...overrides,
  };
  return { given, reads, computed, kept, hurried };
}

const changedPixels = async (records: Promise<DiffRecord>[]) => (await Promise.all(records)).map(({ diff }) => diff.changedPixels);

describe("a pair's record", () => {
  test("is read for every pair asked for at once in one request, and worked out here only where the server holds none", async () => {
    const { given, reads, computed } = sources({ 1: recordText(recordFor(1, "server")), 3: recordText(recordFor(3, "server")) });
    const records = recordsFrom(given);
    expect(await changedPixels([1, 2, 3, 4].map((n) => records.recordOf(pair(n))))).toEqual([1, 1_002, 3, 1_004]);
    expect(reads).toEqual([[pair(1), pair(2), pair(3), pair(4)]]);
    expect(computed.map(({ pair: { current } }) => current)).toEqual([pair(2).current, pair(4).current]);
  });

  test("is asked for once, and then known, in this tab", async () => {
    const { given, reads, computed } = sources({ 1: recordText(recordFor(1, "server")) });
    const records = recordsFrom(given);
    expect([records.had(pair(1)), records.failed(pair(1))]).toEqual([undefined, undefined]);
    await Promise.all([records.recordOf(pair(1)), records.recordOf(pair(1)), records.recordOf(pair(2))]);
    await records.recordOf(pair(1));
    await records.recordOf(pair(2));
    expect(reads).toHaveLength(1);
    expect(computed).toHaveLength(1);
    expect(records.had(pair(1))).toEqual(recordFor(1, "server"));
  });

  test("is worked out here when what's held can't be read, as from a later differ or a broken client", async () => {
    const { given, computed } = sources({ 1: "not json", 2: JSON.stringify({ differ: 2, diff: {}, keys: [] }), 3: JSON.stringify({ ...recordFor(3, "server"), keys: [null] }) });
    const records = recordsFrom(given);
    expect(await changedPixels([1, 2, 3].map((n) => records.recordOf(pair(n))))).toEqual([1_001, 1_002, 1_003]);
    expect(computed).toHaveLength(3);
  });

  test("fails as the read failed when the server might answer later, so whoever asked can try again, and the next ask reads again", async () => {
    let busy = true;
    const { given, computed } = sources(
      { 1: recordText(recordFor(1, "server")) },
      {
        read: async (pairs) => {
          if (busy) throw new RequestError("bad-response", "The server answered 429.", null, 429);
          return pairs.map((one) => ({ ...one, text: recordText(recordFor(1, "server")) }));
        },
      },
    );
    const records = recordsFrom(given);
    const failed = await records.recordOf(pair(1)).catch((error: unknown) => error);
    expect(failed).toMatchObject({ status: 429 });
    expect(records.failed(pair(1))).toBe(failed);
    busy = false;
    expect((await records.recordOf(pair(1))).diff.changedPixels).toBe(1);
    expect(records.had(pair(1))).toEqual(recordFor(1, "server"));
    expect(computed).toEqual([]);
  });

  test("worked out here is kept where the server takes it, and never what was read", async () => {
    const { given, kept } = sources({ 1: recordText(recordFor(1, "server")) });
    const records = recordsFrom(given);
    await Promise.all([records.recordOf(pair(1)), records.recordOf(pair(2))]);
    expect(kept).toEqual([{ pair: pair(2), text: recordText(recordFor(2, "browser")) }]);
  });

  test("worked out here isn't lost when the server won't keep it, and isn't kept where nothing may be", async () => {
    const refusing = sources({}, { keep: async () => Promise.reject(new RequestError("read-only", "No.", null, 403)) });
    expect((await recordsFrom(refusing.given).recordOf(pair(1))).diff.changedPixels).toBe(1_001);
    const cloud = sources({}, { keep: null });
    expect((await recordsFrom(cloud.given).recordOf(pair(1))).diff.changedPixels).toBe(1_001);
  });

  test("a verified look checks the images once and takes precedence over a readable preview", async () => {
    const { given, computed } = sources({ 1: recordText(recordFor(1, "server")) });
    const records = recordsFrom(given);
    expect((await records.recordOf(pair(1))).diff.changedPixels).toBe(1);
    expect(records.had(pair(1), true)).toBeUndefined();
    const check = () => records.recordOf(pair(1), { verified: true });
    expect(await changedPixels([check(), check()])).toEqual([1_001, 1_001]);
    expect(computed).toHaveLength(1);
    expect(records.had(pair(1), true)).toEqual(records.had(pair(1)));
    expect((await records.recordOf(pair(1))).diff.changedPixels).toBe(1_001);
  });

  test("a preview that arrives late cannot replace a verified record", async () => {
    const waiting = Promise.withResolvers<readonly HeldDerived[]>();
    const records = recordsFrom(sources({}, { read: () => waiting.promise }).given);
    const preview = records.recordOf(pair(1));
    const verified = await records.recordOf(pair(1), { verified: true });
    waiting.resolve([{ ...pair(1), text: recordText(recordFor(1, "server")) }]);
    expect(await preview).toEqual(verified);
    expect(records.had(pair(1))).toEqual(verified);
    expect(records.had(pair(1), true)).toEqual(verified);
  });

  test("cannot fall back to a preview on a failed verification and can retry", async () => {
    const { given } = sources({ 1: recordText(recordFor(1, "server")) });
    let refuse = true;
    const records = recordsFrom({ ...given, compute: async (...args) => {
      if (refuse) throw new Error("Image unavailable");
      return given.compute(...args);
    } });
    const preview = await records.recordOf(pair(1));
    await expect(records.recordOf(pair(1), { verified: true })).rejects.toThrow("Image unavailable");
    expect(records.had(pair(1), true)).toBeUndefined();
    expect(records.had(pair(1))).toBe(preview);
    refuse = false;
    expect((await records.recordOf(pair(1), { verified: true })).diff.changedPixels).toBe(1_001);
  });

  test("asked for ahead is worked out with what's on screen once someone asks for it", async () => {
    const { given, computed, hurried } = sources({});
    const records = recordsFrom(given);
    const ahead = records.recordOf(pair(1), { ahead: true });
    const onScreen = records.recordOf(pair(1));
    await Promise.all([ahead, onScreen, records.recordOf(pair(2), { ahead: true })]);
    expect(computed).toEqual([
      { pair: pair(1), ahead: false },
      { pair: pair(2), ahead: true },
    ]);
    expect(hurried).toEqual([pair(1)]);
  });

  test("held from elsewhere, as a story's fixture is, is never read or worked out, and says it's changed", async () => {
    const { given, reads, computed } = sources({});
    const records = recordsFrom(given);
    let heard = 0;
    const stop = records.subscribe(() => heard++);
    const before = records.version();
    records.hold(pair(1), recordFor(1, "server"));
    expect(records.version()).toBeGreaterThan(before);
    expect((await records.recordOf(pair(1))).diff.changedPixels).toBe(1);
    expect([reads, computed]).toEqual([[], []]);
    await Promise.resolve();
    expect(heard).toBeGreaterThan(0);
    stop();
  });
});

describe("reading records", () => {
  afterEach(() => void vi.unstubAllGlobals());
  const answering = (status: number, body: unknown) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })),
    );

  test("takes a server from before records, which answers the route 404 as any it doesn't have, as holding none", async () => {
    answering(404, { error: { code: "not-found", message: "No such route." } });
    expect(await fetchDerived(DIFF_TAG, [pair(1), pair(2)])).toEqual([]);
  });

  test("fails as anything else the server answered, so the page can try again", async () => {
    answering(503, { error: { code: "internal", message: "Busy." } });
    await expect(fetchDerived(DIFF_TAG, [pair(1)])).rejects.toMatchObject({ status: 503 });
  });
});
