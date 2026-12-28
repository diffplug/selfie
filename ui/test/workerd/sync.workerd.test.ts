// The sync routes inside workerd, on its local D1 and R2, as a deployed Worker would run them, but for
// the GitHub seam and D1's REST API. Nothing crosses to Node, and no account is involved. These run in
// order, each on what the last left. See docs/specs/sync.md.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { Blobs, BuiltStorybooks, initStoreSchema, ReceivingStore, RenderBatches, Sql, DerivedBlobs } from "selfie-store";
import { D1BindingAdapter } from "selfie-store/adapters/d1-binding";
import { R2BlobStorage, type R2BucketLike } from "selfie-store/adapters/r2";
import { createSyncApi, type SyncAccess } from "../../src/server/sync.ts";

const ON = { batchId: "00000000-0000-4000-8000-000000000001", gitSha: "e".repeat(40) };

const SHA = "a".repeat(40);
const NEXT_SHA = "00abcdef".repeat(8);
const ENV = "container-linux-arm64-0123456789abcdef";
const FIRST = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** A 4 by 4 image, and the hash that names it in every store. */
const png = fromBase64("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4XmM4IScHRwzEcQCxYxBBF7FZ1QAAAABJRU5ErkJggg==");
const hash = "6fc35503986a1b85896ca807408798a0bbbf1ad557fd91ee6d19f5ba0469e636";
const UNKNOWN_HASH = "f".repeat(64);

const ACCESS: Readonly<Record<string, SyncAccess>> = {
  writer: { view: true, upload: true, decider: "writer-login" },
  ci: { view: false, upload: true, decider: null },
};

let app: ReturnType<typeof createSyncApi>;
let batches: RenderBatches;

const send = (method: string, route: string, token: string, body?: unknown) =>
  app.request(`/projects/42${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
  });

const sendJson = async (method: string, route: string, token: string, body?: unknown) => (await send(method, route, token, body)).json();

const batchFacts = (gitSha: string) => ({ gitSha, environment: ENV, startedAt: 500, dirty: false, storyFilter: null, reusedFromBatch: null, scale: 1, viewport: { width: 1200, height: 900 } });

beforeAll(async () => {
  const sql = new Sql(new D1BindingAdapter(env.DB as never));
  await initStoreSchema(sql);
  const blob = new Blobs(new R2BlobStorage({ bucket: env.BLOBS as R2BucketLike, project: "42" }));
  const store = new ReceivingStore({ sql, blob });
  const storybooks = new BuiltStorybooks({ sql, blob });
  const derived = new DerivedBlobs(blob);
  batches = new RenderBatches({ sql });
  app = createSyncApi({
    open: async (_project, token) => {
      const access = token === null ? undefined : ACCESS[token];
      return access === undefined ? null : { access, defaultBranch: "main", batches, store, storybooks, derived, hasCommit: async () => true };
    },
    findProject: async () => "42",
  });
});

describe("the sync routes, in a Worker", () => {
  it("runs where it says it does", () => {
    expect(navigator.userAgent).toBe("Cloudflare-Workers");
    expect(env.DB.constructor.name).toBe("D1Database");
    expect(env.BLOBS.constructor.name).toBe("R2Bucket");
  });

  it("takes a batch, and the image it lacks", async () => {
    expect(await sendJson("PUT", `/batches/${FIRST}`, "writer", batchFacts(SHA))).toEqual({ status: "recording" });
    expect(await sendJson("POST", "/images/missing", "writer", { hashes: [hash, UNKNOWN_HASH] })).toEqual({ missing: [hash, UNKNOWN_HASH] });
    expect((await send("PUT", `/images/${hash}`, "writer", png)).status).toBe(200);
    expect(await sendJson("POST", "/images/missing", "writer", { hashes: [hash] })).toEqual({ missing: [] });
    expect((await send("POST", `/batches/${FIRST}/renders`, "writer", { renders: [{ story: "a", imageHash: hash }] })).status).toBe(200);
    expect(await sendJson("POST", `/batches/${FIRST}/finish`, "writer", { count: 1, finishedAt: 600 })).toEqual({ status: "complete" });
  });

  it("takes a batch's story filter only as patterns and the unmatched among them", async () => {
    const filtered = "44444444-4444-4444-8444-444444444444";
    const storyFilter = { patterns: ["a*", "nope*"], unmatched: ["nope*"] };
    expect(await sendJson("PUT", `/batches/${filtered}`, "writer", { ...batchFacts(SHA), storyFilter })).toEqual({ status: "recording" });
    for (const malformed of [{}, "a*", { patterns: "a*", unmatched: [] }, { patterns: ["a*"], unmatched: [7] }, { patterns: ["a*"] }]) {
      const response = await send("PUT", `/batches/55555555-5555-4555-8555-555555555555`, "writer", { ...batchFacts(SHA), storyFilter: malformed });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "bad-request" } });
    }
  });

  it("takes the batch a batch reused only as a batch ID, which it keeps as 16 bytes", async () => {
    const reusing = "66666666-6666-4666-8666-666666666666";
    expect(await sendJson("PUT", `/batches/${reusing}`, "writer", { ...batchFacts(SHA), reusedFromBatch: FIRST })).toEqual({ status: "recording" });
    expect((await batches.getBatch(reusing))?.reusedFromBatch).toBe(FIRST);
    for (const malformed of ["not-a-batch", "abcd", "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", 7]) {
      const response = await send("PUT", `/batches/77777777-7777-4777-8777-777777777777`, "writer", { ...batchFacts(SHA), reusedFromBatch: malformed });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "bad-request" } });
    }
  });

  it("merges decisions by latest wins, in any order, on D1's own engine", async () => {
    const decisions = (decision: string, at: number) => ({ environment: ENV, decisions: [{ story: "a", imageHash: hash, decision, at, gitSha: SHA, batchId: FIRST }] });
    expect((await send("POST", "/decisions", "writer", decisions("undone", 700))).status).toBe(200);
    expect((await send("POST", "/decisions", "writer", decisions("approved", 800))).status).toBe(200);
    expect((await send("POST", "/decisions", "writer", decisions("undone", 750))).status).toBe(200);
    const reached = (await sendJson("POST", "/decisions/reached", "writer", { environment: ENV, commits: [SHA] })) as { decisions: unknown[] };
    expect(reached.decisions).toEqual([{ environment: ENV, story: "a", imageHash: hash, decision: "approved", actor: "writer-login", at: 800, gitSha: SHA, batchId: FIRST }]);
  });

  it("takes a batch from CI, and a removal from a person, on D1's own engine", async () => {
    expect((await send("PUT", `/batches/${SECOND}`, "ci", batchFacts(NEXT_SHA))).status).toBe(200);
    expect((await send("POST", `/batches/${SECOND}/renders`, "ci", { renders: [{ story: "a", imageHash: hash }] })).status).toBe(200);
    expect(await sendJson("POST", `/batches/${SECOND}/finish`, "ci", { count: 1, finishedAt: 900 })).toEqual({ status: "complete" });
    expect((await send("POST", "/decisions", "ci", { environment: ENV, decisions: [] })).status).toBe(403);
    const removal = { story: "gone", imageHash: null, decision: "approved", at: 950, gitSha: NEXT_SHA, batchId: SECOND };
    expect((await send("POST", "/decisions", "writer", { environment: ENV, decisions: [removal] })).status).toBe(200);
  });

  it("says what a commit reaches, each decision with its own commit, to whoever can view", async () => {
    const { decisions } = (await sendJson("POST", "/decisions/reached", "writer", { environment: ENV, commits: [NEXT_SHA, SHA] })) as { decisions: unknown[] };
    expect(decisions).toHaveLength(2);
    expect(decisions).toContainEqual({ environment: ENV, story: "a", imageHash: hash, decision: "approved", actor: "writer-login", at: 800, batchId: FIRST, gitSha: SHA });
    expect(decisions).toContainEqual({ environment: ENV, story: "gone", imageHash: null, decision: "approved", actor: "writer-login", at: 950, batchId: SECOND, gitSha: NEXT_SHA });
    expect(await sendJson("POST", "/decisions/reached", "writer", { environment: ENV, commits: [SHA] })).toMatchObject({ decisions: [{ story: "a" }] });
    expect((await send("POST", "/decisions/reached", "ci", { environment: ENV, commits: [SHA] })).status).toBe(403);
  });

  it("finds a commit's base, from a commit it's never heard of, and hands over its renders, on D1's own engine", async () => {
    const onMain = "33333333-3333-4333-8333-333333333333";
    const unheardOf = "c".repeat(40);
    expect((await send("PUT", `/batches/${onMain}`, "ci", { ...batchFacts(SHA), branch: "main" })).status).toBe(200);
    expect((await send("POST", `/batches/${onMain}/renders`, "ci", { renders: [{ story: "a", imageHash: hash }] })).status).toBe(200);
    expect(await sendJson("POST", `/batches/${onMain}/finish`, "ci", { count: 1, finishedAt: 600 })).toEqual({ status: "complete" });
    const base = { environment: ENV, branch: "main", gitSha: unheardOf, commits: [unheardOf, NEXT_SHA, SHA] };
    expect(await sendJson("POST", "/batches/base", "writer", base)).toMatchObject({ batch: { id: onMain, gitSha: SHA, branch: "main", status: "complete" } });
    expect(await sendJson("POST", "/batches/base", "writer", { ...base, gitSha: SHA })).toEqual({ batch: null });
    expect(await sendJson("GET", `/batches/${onMain}/renders`, "writer")).toEqual({ batch: expect.objectContaining({ id: onMain, branch: "main", finishedAt: 600 }), renders: [{ story: "a", imageHash: hash }], next: null });
  });

  it("serves an image's bytes back, from R2", async () => {
    const response = await send("GET", `/images/${hash}`, "writer");
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
  });

  it("says only what an image's type is, so nothing runs what it holds", async () => {
    const { headers } = await send("GET", `/images/${hash}`, "writer");
    expect(headers.get("content-type")).toBe("image/png");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
  });

  // What a real client sends, since a local store keeps WebP. A Worker has no codec, and needs none.
  it("takes a real WebP under the hash it's sent with, as those bytes", async () => {
    const webp = fromBase64("UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAdQiirUo/+BiOh/AAA=");
    const webpHash = "e".repeat(64);
    expect((await send("PUT", `/images/${webpHash}`, "writer", webp)).status).toBe(200);
    const served = await send("GET", `/images/${webpHash}`, "writer");
    expect(served.headers.get("content-type")).toBe("image/webp");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(webp);
  });

  it("refuses what no store keeps, by its form alone", async () => {
    const lossy = new TextEncoder().encode("RIFF\x12\0\0\0WEBPVP8 \x06\0\0\0abcdefghijklm");
    expect(await sendJson("PUT", `/images/${"d".repeat(64)}`, "writer", lossy)).toMatchObject({ error: { code: "bad-image" } });
    expect(await sendJson("PUT", `/images/${"d".repeat(64)}`, "writer", new Uint8Array([1, 2, 3]))).toMatchObject({ error: { code: "bad-image" } });
  });
});
