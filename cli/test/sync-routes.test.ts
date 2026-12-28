// The sync routes over a real store, with a stand-in for what GitHub would say. See docs/specs/sync.md.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { encodePng } from "../src/png.ts";
import { openProject, type Project } from "../src/project.ts";
import { chunks } from "selfie-store";
import { FilesystemBlobStorage } from "selfie-store/adapters/filesystem-blob";
import { createSyncApi, type SyncAccess } from "selfie-ui/sync";
import { SYNC_LIMITS } from "selfie-ui/sync-api";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createHarness, RED, GREEN, BLUE, solid, unsizedBody, type Color, type Harness } from "./support.ts";

const NOW = 1_000_000;
const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);
const ENV = "container-linux-arm64-0123456789abcdef";
const BATCH = "11111111-1111-4111-8111-111111111111";
const OTHER_BATCH = "22222222-2222-4222-8222-222222222222";

const UNKNOWN_HASH = "f".repeat(64);
/** How many requests one invocation of a Worker may make of Cloudflare's own services on its free plan, blob storage among them. */
const WORKER_REQUESTS = 1_000;
const PUSHED = new Set([SHA, OTHER_SHA]);

const ACCESS: Readonly<Record<string, SyncAccess>> = {
  writer: { view: true, upload: true, decider: "writer-login" },
  ci: { view: false, upload: true, decider: null },
  reader: { view: true, upload: false, decider: null },
  nobody: { view: false, upload: false, decider: null },
};

let h: Harness;
let cloud: Project;
let home: string;
let app: ReturnType<typeof createSyncApi>;

const send = (method: string, route: string, token: string, body?: unknown) =>
  app.request(`/projects/42${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
  });

const png = (color: Color) => encodePng(solid(4, 4, color));
const putImage = async (color: Color, token = "writer") => {
  const bytes = await png(color);
  const { hash } = await cloud.store.putImage(bytes);
  return { hash, response: await send("PUT", `/images/${hash}`, token, bytes) };
};

const batchFacts = (overrides: Record<string, unknown> = {}) => ({
  gitSha: SHA,
  environment: ENV,
  startedAt: 500,
  dirty: false,
  storyFilter: null,
  reusedFromBatch: null,
  scale: 1,
  viewport: { width: 1200, height: 900 },
  ...overrides,
});

/** A finished batch here, of story `a` at this image. */
async function sendBatch(id = BATCH, color: Color = RED, overrides: Record<string, unknown> = {}) {
  const { hash } = await putImage(color);
  expect((await send("PUT", `/batches/${id}`, "writer", batchFacts(overrides))).status).toBe(200);
  expect((await send("POST", `/batches/${id}/renders`, "writer", { renders: [{ story: "a", imageHash: hash }] })).status).toBe(200);
  expect((await send("POST", `/batches/${id}/finish`, "writer", { count: 1, finishedAt: 600 })).status).toBe(200);
  return hash;
}

const approve = (hash: string, at = 700) => send("POST", "/decisions", "writer", { environment: ENV, decisions: [{ story: "a", imageHash: hash, decision: "approved", at, gitSha: SHA, batchId: BATCH }] });

beforeEach(async () => {
  h = await createHarness();
  home = await mkdtemp(path.join(tmpdir(), "selfie-cloud-"));
  cloud = await openProject({ cwd: h.repo, env: { SELFIE_HOME: home } });
  app = createSyncApi({
    now: () => NOW,
    maxImageBytes: 10_000,
    // With no token, it's a public repository's anonymous viewer.
    open: async (project, token) => {
      const access = project === "42" ? ACCESS[token ?? "reader"] : undefined;
      return access === undefined ? null : { access, defaultBranch: "main", batches: cloud.batches, store: cloud.store, storybooks: cloud.storybooks, derived: cloud.derived, hasCommit: async (sha) => PUSHED.has(sha) };
    },
    findProject: async (owner, name) => (owner === "diffplug" && name === "selfie" ? "42" : null),
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  cloud.close();
  await rm(home, { recursive: true, force: true });
  await h.destroy();
});

describe("who may ask", () => {
  test("someone who can do nothing there gets the same 404 as for no such project", async () => {
    const nobody = await send("GET", "", "nobody");
    const elsewhere = await app.request("/projects/99", { headers: { authorization: "Bearer writer" } });
    expect(nobody.status).toBe(404);
    expect(await nobody.json()).toEqual(await elsewhere.json());
  });

  test("says what a token may do", async () => {
    expect(await (await send("GET", "", "ci")).json()).toEqual({ view: false, upload: true, decide: false });
    expect(await (await send("GET", "", "writer")).json()).toEqual({ view: true, upload: true, decide: true });
  });

  test("someone who can do something, but not this, gets a 403", async () => {
    expect((await send("POST", "/images/missing", "reader", { hashes: [] })).status).toBe(403);
    expect((await send("POST", "/decisions", "ci", { environment: ENV, decisions: [] })).status).toBe(403);
    expect((await send("POST", "/decisions/reached", "ci", { environment: ENV, commits: [SHA] })).status).toBe(403);
  });

  test("every route answers who's asking before what they asked, so a request that means nothing gets no 400 from a project its caller can't use", async () => {
    // Each with nothing right about it but its project: no batch, hash, tag, or page, and a body that isn't JSON.
    const routes: readonly (readonly [method: string, route: string, needs: "view" | "upload" | "decide"])[] = [
      ["POST", "/images/missing", "upload"],
      ["PUT", "/images/nope", "upload"],
      ["GET", "/images/nope", "view"],
      ["PUT", "/batches/nope", "upload"],
      ["POST", "/batches/nope/renders", "upload"],
      ["POST", "/batches/nope/finish", "upload"],
      ["POST", "/batches/nope/status", "upload"],
      ["POST", "/decisions", "decide"],
      ["POST", "/commits", "upload"],
      ["POST", "/storybooks/files/missing", "upload"],
      ["PUT", "/storybooks/files/nope", "upload"],
      ["GET", "/storybooks/nope", "upload"],
      ["PUT", "/storybooks/nope", "upload"],
      ["POST", "/batches/nope/storybook", "upload"],
      ["GET", "/batches/nope/derived/needed", "upload"],
      ["GET", "/batches/nope/derived/needed?tag=BAD", "upload"],
      ["GET", "/batches/nope/derived/needed?tag=diff-1&after=nope", "upload"],
      ["PUT", "/derived/nope/nope/Diff_1", "upload"],
      ["POST", "/decisions/reached", "view"],
      ["POST", "/batches/base", "view"],
      ["GET", "/batches/nope/renders?after=x", "view"],
    ];
    const ask = (project: string, method: string, route: string, token: string) =>
      app.request(`/projects/${project}${route}`, { method, headers: { authorization: `Bearer ${token}` }, ...(method === "GET" ? {} : { body: "not json" }) });
    const noSuchProject = await (await app.request("/projects/99", { headers: { authorization: "Bearer writer" } })).json();
    for (const [method, route, needs] of routes) {
      const named = `${method} ${route}`;
      for (const response of [await ask("42", method, route, "nobody"), await ask("99", method, route, "writer")]) {
        expect(response.status, named).toBe(404);
        expect(await response.json(), named).toEqual(noSuchProject);
      }
      const lacking = await ask("42", method, route, needs === "view" ? "ci" : "reader");
      expect(lacking.status, named).toBe(403);
      expect(await lacking.json(), named).toMatchObject({ error: { code: "not-allowed" } });
      expect((await ask("42", method, route, "writer")).status, named).toBe(400);
    }
  });

  test("a bearer token counts whatever the case of its scheme, and however many spaces follow it", async () => {
    for (const authorization of ["bearer ci", "BEARER ci", "Bearer   ci"]) {
      expect(await (await app.request("/projects/42", { headers: { authorization } })).json(), authorization).toEqual({ view: false, upload: true, decide: false });
    }
  });

  test("a token from a cookie doesn't count", async () => {
    const response = await app.request("/projects/42/images/missing", { method: "POST", headers: { cookie: "token=writer", "content-type": "application/json" }, body: JSON.stringify({ hashes: [] }) });
    expect(response.status).toBe(403);
  });

  test("finds a repository's project, and says nothing of one it can't", async () => {
    expect(await (await app.request("/repositories/diffplug/selfie")).json()).toEqual({ project: "42" });
    expect((await app.request("/repositories/diffplug/secret")).status).toBe(404);
  });
});

describe("a body that doesn't say its length", () => {
  const BUILD = "d".repeat(64);
  // What each route that reads a body takes at most, and what it says of more.
  const routes: readonly (readonly [method: string, route: string, token: string | null, most: number, code: string])[] = [
    ["POST", "/images/missing", "ci", SYNC_LIMITS.hashesBytes, "body-too-large"],
    ["PUT", `/images/${UNKNOWN_HASH}`, "ci", 10_000, "image-too-large"],
    ["PUT", `/batches/${BATCH}`, "ci", SYNC_LIMITS.jsonBytes, "body-too-large"],
    ["POST", `/batches/${BATCH}/renders`, "ci", SYNC_LIMITS.jsonBytes, "body-too-large"],
    ["POST", `/batches/${BATCH}/finish`, "ci", SYNC_LIMITS.hashesBytes, "body-too-large"],
    ["POST", "/decisions", "writer", SYNC_LIMITS.jsonBytes, "body-too-large"],
    ["POST", "/commits", "ci", SYNC_LIMITS.jsonBytes, "body-too-large"],
    ["POST", "/storybooks/files/missing", "ci", SYNC_LIMITS.hashesBytes, "body-too-large"],
    ["PUT", `/storybooks/files/${UNKNOWN_HASH}`, "ci", 10_000, "file-too-large"],
    ["PUT", `/storybooks/${BUILD}`, "ci", SYNC_LIMITS.jsonBytes, "body-too-large"],
    ["POST", `/batches/${BATCH}/storybook`, "ci", SYNC_LIMITS.hashesBytes, "body-too-large"],
    ["PUT", `/derived/${UNKNOWN_HASH}/${UNKNOWN_HASH}/diff-1`, "ci", SYNC_LIMITS.derivedBytes, "derived-too-large"],
    ["POST", "/decisions/reached", null, SYNC_LIMITS.hashesBytes, "body-too-large"],
    ["POST", "/batches/base", null, SYNC_LIMITS.hashesBytes, "body-too-large"],
  ];
  const sendUnsized = (method: string, route: string, token: string | null, sent: ReturnType<typeof unsizedBody>) =>
    app.request(`/projects/42${route}`, { method, headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), "content-encoding": "gzip" }, ...sent.init });

  test("is read no further than its route takes, and refused", async () => {
    for (const [method, route, token, most, code] of routes) {
      const named = `${method} ${route}`;
      const sent = unsizedBody(2 * most + 1024 * 1024);
      const response = await sendUnsized(method, route, token, sent);
      expect(response.status, named).toBe(413);
      expect(await response.json(), named).toMatchObject({ error: { code } });
      // Refused for passing the most, with a piece or two on their way when it did.
      expect(sent.read(), named).toBeGreaterThan(most);
      expect(sent.read(), named).toBeLessThanOrEqual(most + 64 * 1024);
    }
  });

  test("is taken whole if it's no more than that", async () => {
    const sent = unsizedBody(SYNC_LIMITS.derivedBytes);
    expect((await sendUnsized("PUT", `/derived/${UNKNOWN_HASH}/${UNKNOWN_HASH}/diff-1`, "ci", sent)).status).toBe(200);
    expect(await cloud.derived.get({ current: UNKNOWN_HASH, golden: UNKNOWN_HASH }, "diff-1")).toHaveLength(SYNC_LIMITS.derivedBytes);
  });
});

describe("images", () => {
  test("says which it lacks, and takes them under their own hash", async () => {
    // The image is hashed by the sender's own store, so only the PUT can put it in the cloud's.
    const sender = await openProject({ cwd: h.repo, env: { SELFIE_HOME: h.home } });
    try {
      const { hash } = await sender.store.putImage(await png(RED));
      const bytes = (await sender.store.getImage(hash))!;
      expect(await (await send("POST", "/images/missing", "ci", { hashes: [hash, UNKNOWN_HASH] })).json()).toEqual({ missing: [hash, UNKNOWN_HASH] });
      const response = await send("PUT", `/images/${hash}`, "ci", bytes);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ hash });
      expect(await (await send("POST", "/images/missing", "ci", { hashes: [hash, UNKNOWN_HASH] })).json()).toEqual({ missing: [UNKNOWN_HASH] });
      expect(await cloud.store.getImage(hash)).toEqual(bytes);
    } finally {
      sender.close();
    }
  });

  test("takes bytes under the hash they're sent with, unread, and the first ones stay", async () => {
    const first = await png(BLUE);
    expect((await send("PUT", `/images/${UNKNOWN_HASH}`, "writer", first)).status).toBe(200);
    expect(await (await send("POST", "/images/missing", "writer", { hashes: [UNKNOWN_HASH] })).json()).toEqual({ missing: [] });
    expect((await send("PUT", `/images/${UNKNOWN_HASH}`, "writer", await png(RED))).status).toBe(200);
    expect(new Uint8Array(await (await send("GET", `/images/${UNKNOWN_HASH}`, "reader")).arrayBuffer())).toEqual(new Uint8Array(first));
  });

  test("refuses what no store keeps, and what isn't a hash", async () => {
    const junk = await send("PUT", `/images/${UNKNOWN_HASH}`, "writer", new Uint8Array([1, 2, 3]));
    expect(junk.status).toBe(400);
    expect(await junk.json()).toMatchObject({ error: { code: "bad-image" } });
    expect(await (await send("POST", "/images/missing", "writer", { hashes: [UNKNOWN_HASH] })).json()).toEqual({ missing: [UNKNOWN_HASH] });
    expect((await send("PUT", "/images/nope", "writer", await png(RED))).status).toBe(400);
  });

  test("refuses one too big to take, before reading it", async () => {
    const response = await app.request(`/projects/42/images/${UNKNOWN_HASH}`, {
      method: "PUT",
      headers: { authorization: "Bearer writer", "content-length": "10001" },
      body: new Uint8Array(10_001),
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: "image-too-large" } });
  });

  test("a viewer can read one, kept privately", async () => {
    const { hash } = await putImage(RED);
    const response = await send("GET", `/images/${hash}`, "reader");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await send("GET", `/images/${UNKNOWN_HASH}`, "reader")).status).toBe(404);
  });

  test("an anonymous caller with a bad body gets the same 404 as anyone, not a 400", async () => {
    const response = await app.request("/projects/99/decisions/reached", { method: "POST", body: "not json" });
    expect(response.status).toBe(404);
  });

  test("refuses too many at once", async () => {
    const hashes = Array.from({ length: 501 }, (_, i) => i.toString(16).padStart(64, "f"));
    expect((await send("POST", "/images/missing", "writer", { hashes })).status).toBe(400);
  });
});

describe("batches", () => {
  test("keeps a batch's identity and its times, and reads it back", async () => {
    const hash = await sendBatch();
    const page = await cloud.batches.readBatch(BATCH);
    expect(page.batch).toMatchObject({ id: BATCH, gitSha: SHA, startedAt: 500, finishedAt: 600, status: "complete" });
    expect(page.renders).toEqual([{ story: "a", imageHash: hash }]);
    expect(page.next).toBeNull();
  });

  test("refuses a commit the repository doesn't have, and a dirty tree, and holds nothing", async () => {
    const unpushed = "c".repeat(40);
    const response = await send("PUT", `/batches/${BATCH}`, "writer", batchFacts({ gitSha: unpushed }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "commit-not-pushed" } });
    expect(await (await send("PUT", `/batches/${BATCH}`, "writer", batchFacts({ dirty: true }))).json()).toMatchObject({ error: { code: "batch-dirty" } });
    expect(await cloud.batches.getBatch(BATCH)).toBeNull();
  });

  test("sending one again carries on, and a finished one says so", async () => {
    await sendBatch();
    expect(await (await send("PUT", `/batches/${BATCH}`, "writer", batchFacts())).json()).toEqual({ status: "complete" });
  });

  test("refuses a different batch under an ID it holds", async () => {
    await sendBatch();
    for (const different of [{ gitSha: OTHER_SHA }, { branch: "other" }, { storyFilter: { patterns: ["a*"], unmatched: [] } }, { reusedFromBatch: OTHER_BATCH }]) {
      const response = await send("PUT", `/batches/${BATCH}`, "writer", batchFacts(different));
      expect(response.status, JSON.stringify(different)).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "batch-conflict" } });
    }
    // Its clock may have passed the time it was first given, which is no other batch.
    expect((await send("PUT", `/batches/${BATCH}`, "writer", batchFacts({ startedAt: 400 }))).status).toBe(200);
  });

  test("a partly sent batch can't be read, and can be finished by sending it again", async () => {
    const { hash } = await putImage(RED);
    await send("PUT", `/batches/${BATCH}`, "writer", batchFacts());
    await expect(cloud.batches.readBatch(BATCH)).rejects.toMatchObject({ code: "batch-not-finished" });
    expect((await send("POST", `/batches/${BATCH}/finish`, "writer", { count: 1, finishedAt: 600 })).status).toBe(409);
    await send("POST", `/batches/${BATCH}/renders`, "writer", { renders: [{ story: "a", imageHash: hash }] });
    await send("POST", `/batches/${BATCH}/renders`, "writer", { renders: [{ story: "a", imageHash: hash }] });
    expect(await (await send("POST", `/batches/${BATCH}/finish`, "writer", { count: 1, finishedAt: 600 })).json()).toEqual({ status: "complete" });
  });

  test("a push of a batch that another push finished first still finishes, and a different render is refused", async () => {
    const { hash } = await putImage(RED);
    for (let push = 0; push < 2; push++) expect(await (await send("PUT", `/batches/${BATCH}`, "writer", batchFacts())).json()).toEqual({ status: "recording" });
    for (let push = 0; push < 2; push++) {
      expect((await send("POST", `/batches/${BATCH}/renders`, "writer", { renders: [{ story: "a", imageHash: hash }] })).status).toBe(200);
      expect(await (await send("POST", `/batches/${BATCH}/finish`, "writer", { count: 1, finishedAt: 600 })).json()).toEqual({ status: "complete" });
    }
    const response = await send("POST", `/batches/${BATCH}/renders`, "writer", { renders: [{ story: "a", failure: "boom" }] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "batch-finished" } });
  });

  test("a batch's times can't be later than now, and a resend keeps the first", async () => {
    const { hash } = await putImage(RED);
    await send("PUT", `/batches/${BATCH}`, "writer", batchFacts({ startedAt: NOW + 5 }));
    expect((await send("PUT", `/batches/${BATCH}`, "writer", batchFacts({ startedAt: NOW + 5 }))).status).toBe(200);
    await send("POST", `/batches/${BATCH}/renders`, "writer", { renders: [{ story: "a", imageHash: hash }] });
    await send("POST", `/batches/${BATCH}/finish`, "writer", { count: 1, finishedAt: NOW + 5 });
    expect(await cloud.batches.getBatch(BATCH)).toMatchObject({ startedAt: NOW, finishedAt: NOW });
  });

  test("won't take an image it doesn't hold", async () => {
    await send("PUT", `/batches/${BATCH}`, "writer", batchFacts());
    const response = await send("POST", `/batches/${BATCH}/renders`, "writer", { renders: [{ story: "a", imageHash: UNKNOWN_HASH }] });
    expect(await response.json()).toMatchObject({ error: { code: "unknown-image" } });
  });

  test("keeps a failure with or without an image", async () => {
    const { hash } = await putImage(RED);
    await send("PUT", `/batches/${BATCH}`, "writer", batchFacts());
    await send("POST", `/batches/${BATCH}/renders`, "writer", { renders: [{ story: "a", failure: "boom" }, { story: "b", imageHash: hash, failure: "threw" }] });
    await send("POST", `/batches/${BATCH}/finish`, "writer", { count: 2, finishedAt: 600 });
    const page = await cloud.batches.readBatch(BATCH);
    expect(page.renders).toEqual([{ story: "a", failure: "boom" }, { story: "b", imageHash: hash, failure: "threw" }]);
  });

  test("keeps the window a story laid out in, if it was its own", async () => {
    const { hash } = await putImage(RED);
    await send("PUT", `/batches/${BATCH}`, "writer", batchFacts());
    await send("POST", `/batches/${BATCH}/renders`, "writer", { renders: [{ story: "a", imageHash: hash, viewport: { width: 414, height: 896 } }, { story: "b", imageHash: hash }] });
    expect((await send("POST", `/batches/${BATCH}/renders`, "writer", { renders: [{ story: "c", imageHash: hash, viewport: { width: 0, height: 896 } }] })).status).toBe(400);
    await send("POST", `/batches/${BATCH}/finish`, "writer", { count: 2, finishedAt: 600 });
    const page = await cloud.batches.readBatch(BATCH);
    expect(page.batch.viewport).toEqual({ width: 1200, height: 900 });
    expect(page.renders).toEqual([{ story: "a", imageHash: hash, viewport: { width: 414, height: 896 } }, { story: "b", imageHash: hash }]);
  });

  test("refuses what isn't a batch", async () => {
    expect((await send("PUT", "/batches/nope", "writer", batchFacts())).status).toBe(400);
    expect((await send("PUT", `/batches/${BATCH}`, "writer", batchFacts({ gitSha: "nope" }))).status).toBe(400);
    expect((await send("PUT", `/batches/${BATCH}`, "writer", batchFacts({ scale: "big" }))).status).toBe(400);
    expect((await send("PUT", `/batches/${BATCH}`, "writer", batchFacts({ viewport: null }))).status).toBe(400);
  });
});

describe("decisions", () => {
  const decisionOn = async () => {
    const [newest] = await cloud.batches.decisionsAt(ENV, [SHA]);
    if (newest === undefined) return null;
    const { decision, actor, at, gitSha, batchId } = newest;
    return { decision, actor, at, gitSha, batchId };
  };

  test("are by whoever is pushing, whatever the client says", async () => {
    const hash = await sendBatch();
    await send("POST", "/decisions", "writer", { environment: ENV, decisions: [{ story: "a", imageHash: hash, decision: "approved", actor: "someone-else", at: 700, gitSha: SHA, batchId: BATCH }] });
    expect(await decisionOn()).toEqual({ decision: "approved", actor: "writer-login", at: 700, gitSha: SHA, batchId: BATCH });
  });

  test("the latest wins, and a later one can't be later than now", async () => {
    const hash = await sendBatch();
    await send("POST", "/decisions", "writer", { environment: ENV, decisions: [{ story: "a", imageHash: hash, decision: "undone", at: NOW + 999, gitSha: SHA, batchId: BATCH }] });
    expect(await decisionOn()).toEqual({ decision: "undone", actor: "writer-login", at: NOW, gitSha: SHA, batchId: BATCH });
    await approve(hash, NOW + 1);
    expect((await decisionOn())?.decision).toBe("undone");
  });

  test("refuses a decision on an image this project doesn't hold", async () => {
    const decision = { story: "a", imageHash: "f".repeat(64), decision: "approved", at: 1, gitSha: SHA, batchId: BATCH };
    const response = await send("POST", "/decisions", "writer", { environment: ENV, decisions: [decision] });
    expect(response.status).toBe(404);
    expect(((await response.json()) as any).error.code).toBe("unknown-image");
  });

  test("takes a removal, by whoever is pushing, and the latest wins", async () => {
    const removal = { story: "gone", imageHash: null, decision: "approved", at: 700, gitSha: SHA, batchId: BATCH };
    expect((await send("POST", "/decisions", "writer", { environment: ENV, decisions: [{ ...removal, actor: "someone-else" }] })).status).toBe(200);
    expect(await cloud.batches.decisionsAt(ENV, [SHA])).toEqual([{ ...removal, actor: "writer-login", environment: ENV }]);
    await send("POST", "/decisions", "writer", { environment: ENV, decisions: [{ ...removal, decision: "undone", at: 800 }] });
    await send("POST", "/decisions", "writer", { environment: ENV, decisions: [{ ...removal, at: 750 }] });
    expect(await cloud.batches.decisionsAt(ENV, [SHA])).toMatchObject([{ imageHash: null, decision: "undone", at: 800 }]);
    expect((await send("POST", "/decisions", "ci", { environment: ENV, decisions: [removal] })).status).toBe(403);
  });

  test("won't read a missing image as a removal, which has to say so", async () => {
    const { imageHash: _, ...withoutOne } = { story: "a", imageHash: null, decision: "approved", at: 1, gitSha: SHA, batchId: BATCH };
    expect((await send("POST", "/decisions", "writer", { environment: ENV, decisions: [withoutOne] })).status).toBe(400);
    expect((await send("POST", "/decisions", "writer", { environment: ENV, decisions: [{ ...withoutOne, imageHash: null }] })).status).toBe(200);
  });

  test("refuses what isn't a decision", async () => {
    expect((await send("POST", "/decisions", "writer", { environment: ENV, decisions: [{ story: "a", imageHash: "nope", decision: "approved", at: 1, gitSha: SHA, batchId: BATCH }] })).status).toBe(400);
    expect((await send("POST", "/decisions", "writer", { environment: ENV, decisions: [{ story: "a", imageHash: UNKNOWN_HASH, decision: "maybe", at: 1, gitSha: SHA, batchId: BATCH }] })).status).toBe(400);
  });
});

describe("what a commit reaches", () => {
  const THIRD_SHA = "c".repeat(40);
  const reached = (body: unknown, token = "reader") => send("POST", "/decisions/reached", token, body);
  const decide = (story: string, imageHash: string | null, at: number, gitSha: string, decision = "approved", batchId = BATCH) =>
    send("POST", "/decisions", "writer", { environment: ENV, decisions: [{ story, imageHash, decision, at, gitSha, batchId }] });

  test("answers an anonymous viewer, with who decided, and each decision's commit", async () => {
    const hash = await sendBatch();
    await approve(hash);
    const response = await app.request("/projects/42/decisions/reached", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ environment: ENV, commits: [OTHER_SHA, SHA] }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ decisions: [{ environment: ENV, story: "a", imageHash: hash, decision: "approved", actor: "writer-login", at: 700, batchId: BATCH, gitSha: SHA }] });
  });

  test("leaves out what can't change how a story reads, for each story", async () => {
    const [{ hash: red }, { hash: green }, { hash: blue }] = [await putImage(RED), await putImage(GREEN), await putImage(BLUE)];
    await decide("a", red, 100, SHA);
    await decide("a", blue, 200, SHA);
    await decide("a", green, 300, OTHER_SHA);
    await decide("a", blue, 400, THIRD_SHA);
    await decide("a", red, 500, THIRD_SHA, "undone");
    await decide("b", green, 150, SHA, "undone");
    const { decisions } = (await (await reached({ environment: ENV, commits: [THIRD_SHA, OTHER_SHA, SHA] })).json()) as any;
    expect(decisions.map(({ story, imageHash, at, gitSha }: any) => [story, imageHash, at, gitSha])).toEqual([
      ["a", red, 500, THIRD_SHA],
      ["a", blue, 400, THIRD_SHA],
      ["a", green, 300, OTHER_SHA],
      ["b", green, 150, SHA],
    ]);
  });

  test("is only what those commits and this environment hold, and nothing of commits it's never heard of", async () => {
    const hash = await sendBatch();
    await approve(hash);
    expect(await (await reached({ environment: ENV, commits: [OTHER_SHA] })).json()).toEqual({ decisions: [] });
    expect(await (await reached({ environment: "elsewhere", commits: [SHA] })).json()).toEqual({ decisions: [] });
    expect(await (await reached({ environment: ENV, commits: [] })).json()).toEqual({ decisions: [] });
  });

  test("hands back a removal, as none of any image", async () => {
    await decide("gone", null, 700, SHA);
    const { decisions } = (await (await reached({ environment: ENV, commits: [SHA] })).json()) as any;
    expect(decisions).toEqual([{ environment: ENV, story: "gone", imageHash: null, decision: "approved", actor: "writer-login", at: 700, batchId: BATCH, gitSha: SHA }]);
  });

  test("takes as many commits as the limit, each as long as a SHA-256 repository's, and refuses more", async () => {
    const commits = Array.from({ length: SYNC_LIMITS.shas }, (_, i) => i.toString(16).padStart(64, "f"));
    expect((await reached({ environment: ENV, commits })).status).toBe(200);
    expect((await reached({ environment: ENV, commits: [...commits, SHA] })).status).toBe(400);
  });

  test("refuses what isn't a commit, or an environment", async () => {
    expect((await reached({ environment: ENV, commits: ["abc123"] })).status).toBe(400);
    expect((await reached({ environment: ENV, commits: [SHA.toUpperCase()] })).status).toBe(400);
    expect((await reached({ environment: ENV, commits: SHA })).status).toBe(400);
    expect((await reached({ environment: ENV })).status).toBe(400);
    expect((await reached({ commits: [SHA] })).status).toBe(400);
  });

  test("is for whoever can view, and nobody else", async () => {
    expect((await reached({ environment: ENV, commits: [SHA] }, "ci")).status).toBe(403);
    expect((await reached({ environment: ENV, commits: [SHA] }, "nobody")).status).toBe(404);
  });
});

describe("a commit's base", () => {
  const UNPUSHED = "c".repeat(40);
  const base = (body: unknown, token = "reader") => send("POST", "/batches/base", token, body);
  const asked = (overrides: Record<string, unknown> = {}) => ({ environment: ENV, branch: "main", gitSha: UNPUSHED, commits: [UNPUSHED, OTHER_SHA, SHA], ...overrides });

  test("is the newest finished batch of the branch those commits reach, even from a commit it's never heard of", async () => {
    await sendBatch(BATCH, RED, { branch: "main" });
    await sendBatch(OTHER_BATCH, GREEN, { branch: "main", gitSha: OTHER_SHA, startedAt: 550 });
    const response = await base(asked());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ batch: await cloud.batches.getBatch(OTHER_BATCH) });
    expect(((await (await base(asked({ commits: [UNPUSHED, SHA] }))).json()) as any).batch.id).toBe(BATCH);
  });

  test("is none at the commit itself, on another branch, in another environment, or that those commits don't reach", async () => {
    await sendBatch(BATCH, RED, { branch: "main" });
    for (const overrides of [{ gitSha: SHA }, { branch: "topic" }, { environment: "elsewhere" }, { commits: [UNPUSHED, OTHER_SHA] }]) {
      expect(await (await base(asked(overrides))).json()).toEqual({ batch: null });
    }
  });

  test("hands over a finished batch's renders a page at a time", async () => {
    const { hash } = await putImage(RED);
    await send("PUT", `/batches/${BATCH}`, "writer", batchFacts({ branch: "main" }));
    const renders = Array.from({ length: SYNC_LIMITS.renders + 1 }, (_, i) => ({ story: `s${i}`, imageHash: hash }));
    for (let i = 0; i < renders.length; i += SYNC_LIMITS.renders) await send("POST", `/batches/${BATCH}/renders`, "writer", { renders: renders.slice(i, i + SYNC_LIMITS.renders) });
    expect((await send("GET", `/batches/${BATCH}/renders`, "reader")).status).toBe(409);
    await send("POST", `/batches/${BATCH}/finish`, "writer", { count: renders.length, finishedAt: 600 });

    const first = (await (await send("GET", `/batches/${BATCH}/renders`, "reader")).json()) as any;
    expect(first.renders).toHaveLength(SYNC_LIMITS.renders);
    expect(first.next).not.toBeNull();
    const last = (await (await send("GET", `/batches/${BATCH}/renders?after=${first.next}`, "reader")).json()) as any;
    expect(last).toEqual({ batch: expect.objectContaining({ id: BATCH, finishedAt: 600 }), renders: [expect.objectContaining({ imageHash: hash })], next: null });
    expect(first.batch).toEqual(last.batch);
    expect([...first.renders, ...last.renders].map(({ story }: any) => story).sort()).toEqual(renders.map(({ story }) => story).sort());
  });

  test("takes as many commits as the limit, each as long as a SHA-256 repository's", async () => {
    const commits = Array.from({ length: SYNC_LIMITS.shas }, (_, i) => i.toString(16).padStart(64, "f"));
    expect((await base(asked({ gitSha: "c".repeat(64), commits }))).status).toBe(200);
  });

  test("refuses what isn't a commit, a branch, or a page, and a batch it doesn't hold", async () => {
    expect((await base(asked({ gitSha: "nope" }))).status).toBe(400);
    expect((await base(asked({ branch: "" }))).status).toBe(400);
    expect((await base(asked({ commits: Array.from({ length: SYNC_LIMITS.shas + 1 }, () => SHA) }))).status).toBe(400);
    expect((await send("GET", `/batches/${BATCH}/renders?after=x`, "reader")).status).toBe(400);
    expect((await send("GET", `/batches/${BATCH}/renders`, "reader")).status).toBe(404);
  });

  test("is for whoever can view, and nobody else", async () => {
    await sendBatch(BATCH, RED, { branch: "main" });
    expect((await base(asked(), "ci")).status).toBe(403);
    expect((await base(asked(), "nobody")).status).toBe(404);
    expect((await send("GET", `/batches/${BATCH}/renders`, "ci")).status).toBe(403);
    expect((await send("GET", `/batches/${BATCH}/renders`, "nobody")).status).toBe(404);
    const anonymous = await app.request(`/projects/42/batches/${BATCH}/renders`);
    expect(anonymous.status).toBe(200);
  });
});

describe("built Storybooks", () => {
  const BUILD = "d".repeat(64);

  test("lists a built Storybook's files once all are here, without asking blob storage about each", async () => {
    const files = await Promise.all(["index.html", "assets/a.js"].map(async (path) => ({ path, fileHash: await cloud.storybooks.putFile(new TextEncoder().encode(path)) })));
    const lacked = Array.from({ length: WORKER_REQUESTS }, (_, i) => ({ path: `assets/${i}.js`, fileHash: i.toString(16).padStart(64, "0") }));
    const asked = vi.spyOn(FilesystemBlobStorage.prototype, "has");

    const early = await send("PUT", `/storybooks/${BUILD}`, "ci", { files: [...files, ...lacked] });
    expect(asked.mock.calls.length).toBeLessThan(WORKER_REQUESTS);
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: { code: "missing-files", message: `${lacked.length} of this built Storybook's files aren't here yet.` } });
    expect(await (await send("GET", `/storybooks/${BUILD}`, "ci")).json()).toEqual({ kept: false });

    expect((await send("PUT", `/storybooks/${BUILD}`, "ci", { files })).status).toBe(200);
    expect(await (await send("GET", `/storybooks/${BUILD}`, "ci")).json()).toEqual({ kept: true });
  });
});

describe("derived blobs", () => {
  const kept = new TextEncoder().encode("anything at all, since it's never read here");
  const needed = async (tag = "diff-1", token = "ci") => send("GET", `/batches/${OTHER_BATCH}/derived/needed?tag=${tag}`, token);

  /** `a` approved red at the first commit, and green at the next, so the second batch has one changed pair. */
  async function changedPair() {
    const red = await sendBatch(BATCH, RED);
    await approve(red);
    expect((await send("POST", "/commits", "writer", { commits: [{ sha: SHA, parents: [] }, { sha: OTHER_SHA, parents: [SHA] }] })).status).toBe(200);
    const green = await sendBatch(OTHER_BATCH, GREEN, { gitSha: OTHER_SHA });
    return { current: green, golden: red };
  }

  test("says which changed pairs of a batch lack a tag, and keeps one as it's sent", async () => {
    const pair = await changedPair();
    expect(await (await needed()).json()).toEqual({ pairs: [pair], next: null });
    expect((await send("PUT", `/derived/${pair.current}/${pair.golden}/diff-1`, "ci", kept)).status).toBe(200);
    expect(await (await needed()).json()).toEqual({ pairs: [], next: null });
    expect(await (await needed("diff-2")).json()).toEqual({ pairs: [pair], next: null });
    expect(await cloud.derived.get(pair, "diff-1")).toEqual(kept);
  });

  test("says which pairs lack a tag a page at a time, asking blob storage no more in a request than a Worker may", async () => {
    // Each story changes from one of these images to another, and no two the same way.
    const images = await Promise.all(Array.from({ length: 34 }, async (_, i) => (await cloud.store.putImage(await png([i, 0, 0]))).hash));
    const stories = images.flatMap((golden) => images.flatMap((current) => (current === golden ? [] : [{ current, golden }]))).map((pair, i) => ({ story: `s${i}`, ...pair }));
    expect(stories.length).toBeGreaterThan(WORKER_REQUESTS);
    const sendAll = async (id: string, gitSha: string, imageOf: (story: (typeof stories)[number]) => string) => {
      await send("PUT", `/batches/${id}`, "writer", batchFacts({ gitSha }));
      for (const group of chunks(stories, SYNC_LIMITS.renders)) await send("POST", `/batches/${id}/renders`, "writer", { renders: group.map((story) => ({ story: story.story, imageHash: imageOf(story) })) });
      expect((await send("POST", `/batches/${id}/finish`, "writer", { count: stories.length, finishedAt: 600 })).status).toBe(200);
    };
    await sendAll(BATCH, SHA, ({ golden }) => golden);
    for (const group of chunks(stories, SYNC_LIMITS.decisions)) {
      const decisions = group.map(({ story, golden }) => ({ story, imageHash: golden, decision: "approved", at: 700, gitSha: SHA, batchId: BATCH }));
      expect((await send("POST", "/decisions", "writer", { environment: ENV, decisions })).status).toBe(200);
    }
    expect((await send("POST", "/commits", "writer", { commits: [{ sha: SHA, parents: [] }, { sha: OTHER_SHA, parents: [SHA] }] })).status).toBe(200);
    await sendAll(OTHER_BATCH, OTHER_SHA, ({ current }) => current);
    const [held, ...lacked] = stories.map(({ current, golden }) => ({ current, golden }));
    await cloud.derived.put(held!, "diff-1", kept);

    const asked = vi.spyOn(FilesystemBlobStorage.prototype, "has");
    const pairs: unknown[] = [];
    let pages = 0;
    for (let after: string | null = ""; after !== null; pages += 1) {
      asked.mockClear();
      const response = await send("GET", `/batches/${OTHER_BATCH}/derived/needed?tag=diff-1&after=${after}`, "ci");
      expect(asked.mock.calls.length).toBeLessThan(WORKER_REQUESTS);
      const page = (await response.json()) as { pairs: unknown[]; next: string | null };
      pairs.push(...page.pairs);
      after = page.next;
    }
    expect(pages).toBeGreaterThan(1);
    const byHashes = (a: unknown, b: unknown) => JSON.stringify(a).localeCompare(JSON.stringify(b));
    expect(pairs.sort(byHashes)).toEqual(lacked.sort(byHashes));
    expect((await send("GET", `/batches/${OTHER_BATCH}/derived/needed?tag=diff-1&after=nope`, "ci")).status).toBe(400);
  });

  test("takes one only from an uploader, by two hashes and a tag", async () => {
    const pair = await changedPair();
    expect((await send("PUT", `/derived/${pair.current}/${pair.golden}/diff-1`, "reader", kept)).status).toBe(403);
    expect((await send("PUT", `/derived/${pair.current}/${pair.golden}/diff-1`, "nobody", kept)).status).toBe(404);
    expect((await needed("diff-1", "reader")).status).toBe(403);
    for (const route of [`/derived/${pair.current}/nope/diff-1`, `/derived/${pair.current}/${pair.golden}/Diff_1`]) {
      const response = await send("PUT", route, "ci", kept);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "bad-request" } });
    }
    expect((await send("GET", `/batches/${OTHER_BATCH}/derived/needed`, "ci")).status).toBe(400);
    expect(await cloud.derived.has(pair, "diff-1")).toBe(false);
  });

  test("refuses one too large, before reading it", async () => {
    const response = await app.request(`/projects/42/derived/${UNKNOWN_HASH}/${UNKNOWN_HASH}/diff-1`, {
      method: "PUT",
      headers: { authorization: "Bearer ci", "content-length": String(SYNC_LIMITS.derivedBytes + 1) },
      body: new Uint8Array(SYNC_LIMITS.derivedBytes + 1),
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: "derived-too-large" } });
    expect((await send("PUT", `/derived/${UNKNOWN_HASH}/${UNKNOWN_HASH}/diff-1`, "ci", new Uint8Array(SYNC_LIMITS.derivedBytes))).status).toBe(200);
  });
});
