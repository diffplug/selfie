// push and pull over real loopback HTTP, through a server that breaks one request of the sequence, or every
// request from one on, as a process killed there would. See docs/specs/sync.md -> Pushing and pulling.
import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DIFF_TAG } from "selfie-ui/derived";
import { createSyncApi } from "selfie-ui/sync";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { runCli } from "../src/cli.ts";
import { openProject, type Project } from "../src/project.ts";
import { pullBatch, push, type Remote } from "../src/sync.ts";
import { BLUE, commit, createHarness, fakeRender, git, GREEN, RED, type FakeStory, type Harness } from "./support.ts";

/** `cut`: the server acts on the request, and its 200 stops halfway, so a retry repeats a write it made. `killed`: no answer from here on. */
type Fault = "cut" | "killed";

const BUILD = "b".repeat(64);
// The root test command runs every package in parallel; these exhaustive SQLite and HTTP matrices slow down
// substantially while the renderer's native-browser suite is competing for the same machine.
const SETUP_TIMEOUT_MS = 30_000;
const FAULT_MATRIX_TIMEOUT_MS = 120_000;
let h: Harness;
let cloudHome: string | undefined;
let cloud: Project | undefined;
let server: Server;
let url: string;
let fault: { readonly at: number; readonly kind: Fault } | null = null;
let seen = 0;

async function answer(req: IncomingMessage, res: ServerResponse) {
  const n = seen++;
  const kind = fault !== null && (fault.kind === "killed" ? n >= fault.at : n === fault.at) ? fault.kind : null;
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  if (kind === "killed") return req.socket.destroy();
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
  const { batches, store, storybooks, derived } = cloud!;
  const response = await createSyncApi({
    open: async (project, token) =>
      project === "42" && token === "writer" ? { access: { view: true, upload: true, decider: "writer-login" }, defaultBranch: "main", batches, store, storybooks, derived, hasCommit: async () => true } : null,
    findProject: async (owner, name) => (owner === "diffplug" && name === "selfie" ? "42" : null),
  }).fetch(new Request(`http://127.0.0.1${req.url!.replace(/^\/api/, "")}`, { method: req.method, headers, body: req.method === "GET" ? undefined : Buffer.concat(parts) }));
  const bytes = Buffer.from(await response.arrayBuffer());
  res.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "application/octet-stream", "content-length": String(bytes.length) });
  if (kind !== "cut") return res.end(bytes);
  res.write(bytes.subarray(0, bytes.length >> 1), () => req.socket.destroy());
}

beforeAll(async () => {
  server = createServer((req, res) => void answer(req, res).catch(() => req.socket.destroy()));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  return new Promise<void>((resolve) => server.close(() => resolve()));
});

let stories: readonly FakeStory[];
const render = fakeRender(() => stories, () => undefined);
const laptop = async (...argv: string[]) => {
  let stdout = "";
  const code = await runCli(argv, { cwd: h.repo, env: { SELFIE_HOME: h.home, SELFIE_REMOTE: url, SELFIE_TOKEN: "writer" }, stdout: (text) => void (stdout += text), stderr: () => undefined, render });
  expect(code).toBe(0);
  return JSON.parse(stdout);
};
const remote = (): Remote => ({ url, token: async () => "writer", cantPush: null, retryDelaysMs: [0, 0], fetch });

async function withStore<T>(repo: string, home: string, work: (project: Project) => Promise<T>): Promise<T> {
  const project = await openProject({ cwd: repo, env: { SELFIE_HOME: home } });
  try {
    return await work(project);
  } finally {
    project.close();
  }
}

async function dropCloud() {
  cloud?.close();
  if (cloudHome !== undefined) await rm(cloudHome, { recursive: true, force: true });
}

async function freshCloud() {
  await dropCloud();
  cloudHome = await mkdtemp(path.join(tmpdir(), "selfie-cloud-"));
  cloud = await openProject({ cwd: h.repo, env: { SELFIE_HOME: cloudHome } });
}

/** What a store holds of a batch: the batch, its renders and whether it has their images, and the decisions its commit reaches. */
async function heldOf(project: Project, batchId: string) {
  const batch = await project.batches.getBatch(batchId);
  if (batch === null) return null;
  const { renders } = await project.batches.readBatch(batchId);
  const decisions = await project.batches.decisionsAt(batch.environment, git(h.repo, "rev-list", batch.gitSha).split("\n"));
  return {
    status: batch.status,
    finishedAt: batch.finishedAt,
    renders: await Promise.all(renders.map(async ({ story, imageHash }) => ({ story, imageHash, image: imageHash != null && (await project.store.getImage(imageHash)) !== null }))),
    decisions: decisions.map(({ story, imageHash, decision, at, gitSha, batchId: on }) => ({ story, imageHash, decision, at, gitSha, on })).sort((a, b) => `${a.story}${a.on}`.localeCompare(`${b.story}${b.on}`)),
  };
}

let first: string;
let second: string;

/** The laptop holds an approved batch, then a later one with a story changed and one added, both approved, and a built Storybook kept. */
beforeEach(async () => {
  h = await createHarness();
  git(h.repo, "remote", "add", "origin", "https://github.com/diffplug/selfie.git");
  await freshCloud();
  fault = null;
  stories = [{ id: "a", color: RED }, { id: "b", color: GREEN }];
  first = (await laptop("render")).batchId;
  await laptop("approve", first, "--all");
  await commit(h.repo, "blue");
  stories = [{ id: "a", color: BLUE }, { id: "b", color: GREEN }, { id: "c", color: [9, 9, 9] }];
  second = (await laptop("render")).batchId;
  await laptop("approve", second, "--story", "a");
  await laptop("approve", second, "--story", "c");
  await withStore(h.repo, h.home, async ({ storybooks }) => {
    const files = await Promise.all(["<!doctype html>", "x".repeat(100)].map(async (text, i) => ({ path: `file-${i}`, fileHash: await storybooks.putFile(new TextEncoder().encode(text)) })));
    await storybooks.putStorybook(BUILD, files);
    await storybooks.recordBatchStorybook(second, BUILD);
  });
}, SETUP_TIMEOUT_MS);
afterEach(async () => {
  await dropCloud();
  cloud = cloudHome = undefined;
  await h.destroy();
});

const pushing = (batch: string) => withStore(h.repo, h.home, (project) => push(project, remote(), { batch, native: undefined }));

/** How many requests a clean run makes, which each fault is then tried at, one at a time. */
async function requestsOf(work: () => Promise<unknown>): Promise<number> {
  seen = 0;
  await work();
  return seen;
}

/** Runs it under the fault, and if that fails, once more without. */
async function underFault(at: number, kind: Fault, work: () => Promise<unknown>): Promise<void> {
  seen = 0;
  fault = { at, kind };
  const outcome = await work().then(
    () => null,
    (error: unknown) => error,
  );
  fault = null;
  if (outcome === null) return;
  // Only a run that stops getting answers may fail, and it says it couldn't reach the remote.
  expect({ kind, at, outcome }).toMatchObject({ kind: "killed", at, outcome: { code: "remote-unreachable" } });
  await work();
}

test("a push whose answer is cut off, or that is killed, at any request, ends with the remote holding all of it and each decision once", async () => {
  await pushing(first);
  const sequence = await requestsOf(() => pushing(second));
  const expected = await heldOf(cloud!, second);
  expect(expected).toMatchObject({ status: "complete", renders: [{ image: true }, { image: true }, { image: true }] });
  const pair = { current: expected!.renders[0]!.imageHash!, golden: (await withStore(h.repo, h.home, ({ batches }) => batches.readBatch(first))).renders[0]!.imageHash! };
  for (const kind of ["cut", "killed"] as const) {
    for (let at = 0; at < sequence; at++) {
      await freshCloud();
      await pushing(first);
      await underFault(at, kind, () => pushing(second));
      expect({ kind, at, held: await heldOf(cloud!, second) }).toEqual({ kind, at, held: expected });
      expect({ kind, at, build: await cloud!.storybooks.storybookOfBatch(second), record: await cloud!.derived.has(pair, DIFF_TAG) }).toEqual({ kind, at, build: BUILD, record: true });
    }
  }
}, FAULT_MATRIX_TIMEOUT_MS);

test("a pull of a batch whose answer is cut off, or that is killed, at any request, ends with this store holding what the remote does", async () => {
  await pushing(first);
  await pushing(second);
  const desktop = path.join(h.scratch, "desktop");
  execFileSync("git", ["clone", "--quiet", h.repo, desktop]);
  git(desktop, "remote", "set-url", "origin", "https://github.com/diffplug/selfie.git");
  let homes = 0;
  const nextHome = () => path.join(h.scratch, `desktop-home-${homes++}`);
  const pulling = (home: string) => withStore(desktop, home, (project) => pullBatch(project, remote(), second));
  const heldThere = (home: string) => withStore(desktop, home, async (here) => ({ batch: await heldOf(here, second), base: await heldOf(here, first) }));
  const cleanHome = nextHome();
  const sequence = await requestsOf(() => pulling(cleanHome));
  const expected = { batch: await heldOf(cloud!, second), base: await heldOf(cloud!, first) };
  expect(await heldThere(cleanHome)).toEqual(expected);
  for (const kind of ["cut", "killed"] as const) {
    for (let at = 0; at < sequence; at++) {
      const home = nextHome();
      await underFault(at, kind, () => pulling(home));
      expect({ kind, at, ...(await heldThere(home)) }).toEqual({ kind, at, ...expected });
    }
  }
}, FAULT_MATRIX_TIMEOUT_MS);

test("the same push run twice at once finishes both times, and the remote holds it once", async () => {
  await pushing(first);
  const [one, two] = await Promise.all([pushing(second), pushing(second)]);
  expect([one, two]).toMatchObject([{ batchId: second, storybook: true }, { batchId: second, storybook: true }]);
  const here = await withStore(h.repo, h.home, (project) => heldOf(project, second));
  const there = await heldOf(cloud!, second);
  expect(there).toMatchObject({ status: "complete", renders: here!.renders });
  const named = (held: typeof here) => held!.decisions.map(({ story, imageHash, on }) => [story, imageHash, on]);
  expect(named(there)).toEqual(named(here));
});
