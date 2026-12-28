// push and pull between two machines and a cloud store, on real Git and real stores, with a stand-in
// for GitHub. See docs/specs/sync.md.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import tls, { createServer as createTlsServer } from "node:tls";
import { builtClient, createLocalApp } from "selfie-ui/local";
import { DIFF_TAG, readRecord } from "selfie-ui/derived";
import { createSyncApi, type SyncAccess, type SyncHost } from "selfie-ui/sync";
import { SYNC_LIMITS } from "selfie-ui/sync-api";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { DecisionKind } from "selfie-store";
import { runCli } from "../src/cli.ts";
import { encodePng } from "../src/png.ts";
import { approvedSinceOf, openProject, type Project } from "../src/project.ts";
import { jobToken, pull, type Remote } from "../src/sync.ts";
import { localReviewSource } from "../src/ui.ts";
import { BLUE, commit, createHarness, fakeRender, git, GREEN, RED, solid, type FakeStory, type Harness, writeTestConfig } from "./support.ts";

const REMOTE = "http://127.0.0.1:9";
/** What the cloud would answer, in the shape the client calls it. */
const toCloud = (async (url: string, init?: RequestInit) => app.request(new URL(url).pathname.replace(/^\/api/, "") + new URL(url).search, init)) as typeof fetch;

const ACCESS: Readonly<Record<string, SyncAccess>> = {
  writer: { view: true, upload: true, decider: "writer-login" },
  ci: { view: false, upload: true, decider: null },
  reader: { view: true, upload: false, decider: null },
};

let h: Harness;
let cloudHome: string;
let cloud: Project;
let pushedCommits: Set<string> | null;
let host: SyncHost;
let app: ReturnType<typeof createSyncApi>;

/** Runs a command on a machine, as a token, against the cloud. */
function machine(repo: string, home: string, fetchWith: () => typeof fetch = () => toCloud) {
  const render = fakeRender(() => stories, () => undefined);
  return async (token: string | null, ...argv: string[]) => {
    let stdout = "";
    const code = await runCli(argv, {
      cwd: repo,
      env: { SELFIE_HOME: home, SELFIE_REMOTE: REMOTE, ...(token === null ? {} : { SELFIE_TOKEN: token }) },
      stdout: (text) => {
        stdout += text;
      },
      stderr: () => undefined,
      render,
      fetch: fetchWith(),
    });
    return { code, json: JSON.parse(stdout) };
  };
}

const headOf = () => git(h.repo, "rev-parse", "HEAD");

let laptop: ReturnType<typeof machine>;
let stories: readonly FakeStory[];

const record = async (run = laptop) => (await run("writer", "render")).json.batchId as string;
/** A batch on the laptop with every image approved. */
async function approved() {
  const batchId = await record();
  await laptop(null, "approve", batchId, "--all");
  return batchId;
}

/** The image hashes of a batch on the laptop. */
async function imagesOf(batchId: string) {
  const local = await openProject({ cwd: h.repo, env: { SELFIE_HOME: h.home } });
  try {
    return (await local.batches.readBatch(batchId)).renders.map(({ imageHash }) => imageHash);
  } finally {
    local.close();
  }
}

/** Does this with a machine's store, which is closed again after. */
async function withStore<T>(repo: string, home: string, work: (project: Project) => Promise<T>): Promise<T> {
  const project = await openProject({ cwd: repo, env: { SELFIE_HOME: home } });
  try {
    return await work(project);
  } finally {
    project.close();
  }
}

/** An approval or an undo of every image of a batch, as someone decides it on the remote itself. */
async function decideOnCloud(batchId: string, decision: DecisionKind = "approved") {
  const { batch, renders } = await cloud.batches.readBatch(batchId);
  await cloud.batches.decide({ environment: batch.environment, decision, actor: "someone-on-the-remote", renders: renders.map(({ story, imageHash }) => ({ story, imageHash: imageHash! })), on: { batchId, gitSha: batch.gitSha } });
  return batch;
}

beforeEach(async () => {
  h = await createHarness();
  git(h.repo, "remote", "add", "origin", "https://github.com/diffplug/selfie.git");
  stories = [{ id: "a", color: RED }, { id: "b", color: GREEN }];
  laptop = machine(h.repo, h.home);
  cloudHome = await mkdtemp(path.join(tmpdir(), "selfie-cloud-"));
  cloud = await openProject({ cwd: h.repo, env: { SELFIE_HOME: cloudHome } });
  pushedCommits = null;
  host = {
    open: async (project, token) => {
      const access = project === "42" && token !== null ? ACCESS[token] : undefined;
      return access === undefined ? null : { access, defaultBranch: "main", batches: cloud.batches, store: cloud.store, storybooks: cloud.storybooks, derived: cloud.derived, hasCommit: async (sha) => pushedCommits === null || pushedCommits.has(sha) };
    },
    findProject: async (owner, name) => (owner === "diffplug" && name === "selfie" ? "42" : null),
  };
  app = createSyncApi(host);
});
afterEach(async () => {
  cloud.close();
  await rm(cloudHome, { recursive: true, force: true });
  await h.destroy();
});

describe("pushing", () => {
  test("sends a batch, its images, and its decisions", async () => {
    const batchId = await approved();
    const { code, json } = await laptop("writer", "push");
    expect(code).toBe(0);
    expect(json).toMatchObject({ batchId, images: { sent: 2, alreadyThere: 0 }, decisions: 2 });
    expect(json).not.toHaveProperty("goldens");
    const head = headOf();
    const held = await cloud.batches.getBatch(batchId);
    expect(held).toMatchObject({ id: batchId, gitSha: head, status: "complete" });
    expect(await cloud.batches.decisionsAt(held!.environment, [head])).toHaveLength(2);
  });

  test("keeps the comparison of what a branch approved with what its base had, which no one commit compared", async () => {
    const before = (await imagesOf(await approved()))[0]!;
    await laptop("writer", "push");
    git(h.repo, "checkout", "-b", "feature");
    for (const color of [BLUE, [1, 2, 3]] as const) {
      await commit(h.repo, `makes it ${color}`);
      stories = [{ id: "a", color }, { id: "b", color: GREEN }];
      await approved();
      await laptop("writer", "push");
    }
    await commit(h.repo, "changes nothing");
    const after = (await imagesOf(await record()))[0]!;
    await laptop("writer", "push");
    expect(await cloud.derived.has({ current: after, golden: before }, DIFF_TAG)).toBe(true);
  });

  test("sends the record of what a branch changed since its base, approved or not", async () => {
    await approved();
    await laptop("writer", "push");
    // main makes `a` blue, and nobody approves it, so what's approved and what main renders differ.
    await commit(h.repo, "makes it blue");
    stories = [{ id: "a", color: BLUE }, { id: "b", color: GREEN }];
    const base = (await imagesOf(await record()))[0]!;
    await laptop("ci", "push");
    git(h.repo, "checkout", "-b", "feature");
    await commit(h.repo, "makes it another color");
    stories = [{ id: "a", color: [1, 2, 3] }, { id: "b", color: GREEN }];
    const after = (await imagesOf(await record()))[0]!;
    await laptop("ci", "push");
    expect(await cloud.derived.has({ current: after, golden: base }, DIFF_TAG)).toBe(true);
  });

  /** A batch on the laptop where `a` changed from what's approved and pushed, and the pair it changed. */
  async function changedOnLaptop() {
    const golden = (await imagesOf(await approved()))[0]!;
    await laptop("writer", "push");
    await commit(h.repo, "makes it blue");
    stories = [{ id: "a", color: BLUE }, { id: "b", color: GREEN }];
    const batchId = await record();
    return { batchId, pair: { current: (await imagesOf(batchId))[0]!, golden } };
  }

  test("sends the record a review kept, as it kept it, and nothing the cloud holds", async () => {
    const { batchId, pair } = await changedOnLaptop();
    await laptop(null, "review", batchId);
    const keptHere = await withStore(h.repo, h.home, (project) => project.derived.get(pair, DIFF_TAG));
    expect(readRecord(new TextDecoder().decode(keptHere!))).toMatchObject({ differ: 1, keys: [expect.any(String)] });
    expect((await laptop("writer", "push")).json.diffs).toBe(1);
    expect(await cloud.derived.get(pair, DIFF_TAG)).toEqual(keptHere);
    expect((await laptop("writer", "push")).json.diffs).toBe(0);
  });

  test("skips a kept record too large for the cloud to keep, and counts only what it sent", async () => {
    const { batchId, pair } = await changedOnLaptop();
    await laptop(null, "review", batchId);
    await withStore(h.repo, h.home, async (project) => {
      // Still readable, since a record's unknown fields are ignored, but past what the cloud keeps.
      const kept = JSON.parse(new TextDecoder().decode((await project.derived.get(pair, DIFF_TAG))!));
      const large = new TextEncoder().encode(JSON.stringify({ ...kept, padding: "x".repeat(SYNC_LIMITS.derivedBytes) }));
      expect(readRecord(new TextDecoder().decode(large))).not.toBeNull();
      await project.derived.put(pair, DIFF_TAG, large);
    });
    const { code, json } = await laptop("writer", "push");
    expect(code).toBe(0);
    expect(json.diffs).toBe(0);
    expect(await cloud.derived.has(pair, DIFF_TAG)).toBe(false);
  });

  test("works out a record the cloud wants and this store lacks, and keeps it here too", async () => {
    const { pair } = await changedOnLaptop();
    await laptop("writer", "push");
    const sent = await cloud.derived.get(pair, DIFF_TAG);
    expect(sent).not.toBeNull();
    expect(await withStore(h.repo, h.home, (project) => project.derived.get(pair, DIFF_TAG))).toEqual(sent);
  });

  test("asks which records the remote wants a page at a time, and sends every page's", async () => {
    const [redA, greenB] = await imagesOf(await approved());
    await laptop("writer", "push");
    await commit(h.repo, "changes both");
    stories = [{ id: "a", color: BLUE }, { id: "b", color: [1, 2, 3] }];
    const [blueA, otherB] = await imagesOf(await record());
    // The cloud's own answer, handed over a pair to a page.
    let left: unknown[] | null = null;
    const after: (string | null)[] = [];
    const paged = machine(h.repo, h.home, () => (async (url: string, init?: RequestInit) => {
      if (!url.includes("/derived/needed")) return toCloud(url, init);
      after.push(new URL(url).searchParams.get("after"));
      left ??= ((await (await toCloud(url, init)).json()) as { pairs: unknown[] }).pairs;
      const pair = left.shift();
      return Response.json({ pairs: [pair], next: left.length > 0 ? "the-next-page" : null });
    }) as typeof fetch);
    const { code, json } = await paged("writer", "push");
    expect(code).toBe(0);
    expect(json.diffs).toBe(2);
    expect(after).toEqual(["", "the-next-page"]);
    expect(await cloud.derived.hasEach([{ current: blueA!, golden: redA! }, { current: otherB!, golden: greenB! }], DIFF_TAG)).toEqual([true, true]);
  });

  test("takes a remote with no route for records as wanting none", async () => {
    const { pair } = await changedOnLaptop();
    const old = machine(h.repo, h.home, () => (async (url: string, init?: RequestInit) =>
      url.includes("/derived/") ? Response.json({ error: { code: "not-found", message: "No such route." } }, { status: 404 }) : toCloud(url, init)) as typeof fetch);
    const { code, json } = await old("writer", "push");
    expect(code).toBe(0);
    expect(json.diffs).toBe(0);
    expect(await cloud.derived.has(pair, DIFF_TAG)).toBe(false);
  });

  /** Keeps a built Storybook of these files on the laptop, as the one that rendered this batch. */
  async function keepStorybook(batchId: string, contents: readonly Uint8Array[]) {
    const build = "b".repeat(64);
    await withStore(h.repo, h.home, async (project) => {
      const files = await Promise.all(contents.map(async (bytes, i) => ({ path: `file-${i}`, fileHash: await project.storybooks.putFile(bytes) })));
      await project.storybooks.putStorybook(build, files);
      await project.storybooks.recordBatchStorybook(batchId, build);
    });
    return build;
  }

  test("sends the built Storybook that rendered a batch", async () => {
    const batchId = await record();
    const build = await keepStorybook(batchId, [new TextEncoder().encode("<!doctype html>")]);
    const { code, json } = await laptop("ci", "push");
    expect(code).toBe(0);
    expect(json.storybook).toBe(true);
    expect(await cloud.storybooks.storybookOfBatch(batchId)).toBe(build);
  });

  test("sends a batch without its built Storybook when the cloud won't take one of its files", async () => {
    app = createSyncApi({ ...host, maxImageBytes: 1_024 });
    const batchId = await record();
    const build = await keepStorybook(batchId, [new TextEncoder().encode("<!doctype html>"), new Uint8Array(2_048)]);
    const { code, json } = await laptop("ci", "push");
    expect(code).toBe(0);
    expect(json).toMatchObject({ batchId, images: { sent: 2 }, storybook: false });
    expect((await cloud.batches.getBatch(batchId))?.status).toBe("complete");
    expect(await cloud.storybooks.has(build)).toBe(false);
    expect(await cloud.storybooks.storybookOfBatch(batchId)).toBeNull();
  });

  test("names who pushed as a decision's author, not what the laptop says", async () => {
    const batchId = await approved();
    await laptop("writer", "push");
    const { batch } = await cloud.batches.readBatch(batchId);
    const decisions = await cloud.batches.decisionsAt(batch.environment, [batch.gitSha]);
    expect(decisions.map(({ actor }) => actor)).toEqual(["writer-login", "writer-login"]);
  });

  test("is safe to run again, and sends nothing twice", async () => {
    await approved();
    await laptop("writer", "push");
    expect((await laptop("writer", "push")).json).toMatchObject({ images: { sent: 0, alreadyThere: 2 } });
  });

  test("takes no --accept any more", async () => {
    await approved();
    expect((await laptop("writer", "push", "--accept")).code).toBe(2);
  });

  test("sends only the images the cloud lacks", async () => {
    await approved();
    await laptop("writer", "push");
    await commit(h.repo, "second");
    stories = [{ id: "a", color: RED }, { id: "b", color: [1, 2, 3] }];
    await record();
    expect((await laptop("writer", "push")).json.images).toEqual({ sent: 1, alreadyThere: 1 });
  });

  test("a commit GitHub doesn't have costs nothing", async () => {
    pushedCommits = new Set();
    const batchId = await approved();
    const { code, json } = await laptop("writer", "push");
    expect(code).toBe(2);
    expect(json.error.code).toBe("commit-not-pushed");
    expect(await cloud.batches.getBatch(batchId)).toBeNull();
    const [{ imageHash }] = (await laptop(null, "review", batchId)).json.differences;
    expect(await cloud.store.missingImages([imageHash])).toEqual([imageHash]);
  });

  test("CI uploads with no decisions", async () => {
    const batchId = await record();
    const { code, json } = await laptop("ci", "push");
    expect(code).toBe(0);
    expect(json).toMatchObject({ decisions: null, images: { sent: 2 } });
    const held = (await cloud.batches.getBatch(batchId))!;
    expect(held.status).toBe("complete");
    expect(await cloud.batches.decisionsAt(held.environment, [held.gitSha])).toEqual([]);
  });

  test("a person's approvals hold for what CI renders at a merge commit, with nothing decided there", async () => {
    // A person approves these images on a branch, and pushes.
    const onBranch = await record();
    await laptop(null, "approve", onBranch, "--all");
    await laptop("writer", "push", onBranch);
    // The same images at the merge commit, rendered by CI.
    await commit(h.repo, "merge");
    const onMerge = await record();
    const { code, json } = await laptop("ci", "push", onMerge);
    expect(code).toBe(0);
    expect(json).toMatchObject({ batchId: onMerge, decisions: null });
    expect(await cloud.batches.compareReached(onMerge)).toMatchObject({ renders: [], unchangedCount: 2 });
  });

  test("CI on a fresh machine, which has never pulled, has its unchanged batch read by the cloud's approvals", async () => {
    await approved();
    await laptop("writer", "push");
    await commit(h.repo, "merge");
    // Nothing here but the checkout.
    const fresh = machine(h.repo, path.join(h.scratch, "ci-home"));
    const batchId = (await fresh("ci", "render")).json.batchId;
    const { code, json } = await fresh("ci", "push");
    expect(code).toBe(0);
    expect(json).toMatchObject({ batchId, decisions: null, images: { sent: 0 } });
    expect(await cloud.batches.compareReached(batchId)).toMatchObject({ renders: [], unchangedCount: 2 });
  });

  test("the default is the newest from a clean tree, and skips a dirty one", async () => {
    const older = await record();
    stories = [{ id: "a", color: BLUE }, { id: "b", color: BLUE }];
    const clean = await record();
    expect(clean).not.toBe(older);
    await writeFile(path.join(h.repo, "file.txt"), "uncommitted\n");
    stories = [{ id: "a", color: GREEN }, { id: "b", color: GREEN }];
    await record();
    expect((await laptop("writer", "push")).json.batchId).toBe(clean);
  });

  test.each([
    ["another image", (other: Uint8Array) => other],
    ["bytes that don't decode", (other: Uint8Array) => other.subarray(0, other.length - 1)],
  ])("won't send a copy holding %s, and says which", async (_, damage) => {
    const batchId = await approved();
    const [hash, other] = await imagesOf(batchId);
    const local = await openProject({ cwd: h.repo, env: { SELFIE_HOME: h.home } });
    const blobs = path.join(local.directory, "blobs", "images");
    local.close();
    await writeFile(path.join(blobs, hash!), damage(await readFile(path.join(blobs, other!))));
    const { code, json } = await laptop("writer", "push");
    expect(code).toBe(2);
    expect(json.error.code).toBe("corrupt-image");
    expect(json.error.message).toContain(hash);
    expect(await cloud.store.lookupKey(hash!)).toBeNull();
  });

  test("a batch from a dirty tree is refused, by name, and stores nothing", async () => {
    await writeFile(path.join(h.repo, "file.txt"), "uncommitted\n");
    const dirty = await record();
    const { code, json } = await laptop("writer", "push", dirty);
    expect(code).toBe(2);
    expect(json.error.code).toBe("batch-dirty");
    expect(await cloud.batches.getBatch(dirty)).toBeNull();
  });

  test("a push that dies partway is finished by pushing again", async () => {
    const batchId = await approved();
    let imagesLeft = 1;
    const flaky = machine(h.repo, h.home, () => (async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT" && url.includes("/images/") && imagesLeft-- <= 0) throw new Error("connection lost");
      return toCloud(url, init);
    }) as typeof fetch);
    expect((await flaky("writer", "push")).code).toBe(2);
    expect((await cloud.batches.getBatch(batchId))?.status).toBe("recording");
    const { code, json } = await laptop("writer", "push");
    expect(code).toBe(0);
    expect(json).toMatchObject({ images: { sent: 1, alreadyThere: 1 } });
    expect((await cloud.batches.getBatch(batchId))?.status).toBe("complete");
  });

  test("says when there's nothing at HEAD to push", async () => {
    const { code, json } = await laptop("writer", "push");
    expect(code).toBe(2);
    expect(json.error.code).toBe("unknown-batch");
  });

  test("someone who can't upload gets a clear refusal", async () => {
    await record();
    const { code, json } = await laptop("reader", "push");
    expect(code).toBe(2);
    expect(json.error.code).toBe("not-allowed");
  });

  test("says the code a remote logged its error under", async () => {
    await record();
    let stdout = "";
    let stderr = "";
    const failing = async () => Response.json({ error: { code: "not-allowed", message: "This token can't upload.", id: "7K3MQ9XP" } }, { status: 403 });
    const code = await runCli(["push"], {
      cwd: h.repo,
      env: { SELFIE_HOME: h.home, SELFIE_REMOTE: REMOTE, SELFIE_TOKEN: "writer" },
      stdout: (text) => void (stdout += text),
      stderr: (text) => void (stderr += text),
      fetch: failing as typeof fetch,
    });
    expect(code).toBe(2);
    expect(stderr).toBe("selfie: This token can't upload.\nError code: 7K3MQ9XP\n");
    expect(JSON.parse(stdout).error).toEqual({ code: "not-allowed", message: "This token can't upload.", id: "7K3MQ9XP" });
  });

  test("from GitHub Actions says what the job lacks, before asking anything", async () => {
    await record();
    const push = async (env: NodeJS.ProcessEnv) => {
      let stdout = "";
      const code = await runCli(["push"], { cwd: h.repo, env: { SELFIE_HOME: h.home, SELFIE_REMOTE: REMOTE, GITHUB_ACTIONS: "true", ...env }, stdout: (text) => void (stdout += text), stderr: () => undefined, fetch: toCloud });
      return { code, error: JSON.parse(stdout).error as { code: string; message: string } | undefined };
    };
    expect(await push({ GITHUB_EVENT_NAME: "push" })).toMatchObject({ code: 2, error: { code: "no-job-token", message: expect.stringContaining("id-token: write") } });
    const asks = { ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.test/?v=1", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "x" };
    expect(await push({ GITHUB_EVENT_NAME: "pull_request", ...asks })).toMatchObject({ code: 2, error: { code: "no-job-token", message: expect.stringContaining("pull_request") } });
    // One it's given goes ahead of the job's own, whatever started it.
    expect((await push({ GITHUB_EVENT_NAME: "pull_request", ...asks, SELFIE_TOKEN: "writer" })).code).toBe(0);
  });

  test("someone who can't see it learns nothing", async () => {
    await record();
    const { code, json } = await laptop("stranger", "push");
    expect(code).toBe(2);
    expect(json.error.code).toBe("not-found");
  });
});

describe("a GitHub Actions job's token", () => {
  const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  let clock: number;
  let asked: { url: string; authorization: string }[];
  let answers: ({ status: number; body: string } | Error)[];
  // GitHub's clock is an hour ahead of this machine's.
  const lasting = (seconds: number, name: string) => ({ status: 200, body: JSON.stringify({ value: `h.${encoded({ iat: 1e9, exp: 1e9 + seconds, name })}.s` }) });
  const nameIn = (token: string) => (JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as { name: string }).name;
  const asking = () =>
    jobToken("https://token.test/ask?v=1", "the-request-token", "https://app.test", async (url, authorization) => {
      asked.push({ url: url.href, authorization });
      const answer = answers.shift()!;
      if (answer instanceof Error) throw answer;
      return answer;
    }, () => clock, async () => undefined);
  beforeEach(() => {
    [clock, asked, answers] = [0, [], []];
  });

  test("is made for the remote alone, asked for once at a time, and replaced before it runs out", async () => {
    answers = [lasting(300, "first"), lasting(300, "second")];
    const token = asking();
    expect((await Promise.all([token(), token(), token()])).map(nameIn)).toEqual(["first", "first", "first"]);
    expect(asked).toEqual([{ url: `https://token.test/ask?v=1&audience=${encodeURIComponent("https://app.test")}`, authorization: "Bearer the-request-token" }]);
    clock = 239_000;
    expect(nameIn(await token())).toBe("first");
    clock = 240_000;
    expect(nameIn(await token())).toBe("second");
  });

  test("is asked for again when GitHub fails, and then says so without saying what came", async () => {
    answers = [new Error("reset"), { status: 500, body: "" }, lasting(300, "third")];
    const token = asking();
    expect(nameIn(await token())).toBe("third");
    clock = 240_000;
    answers = [1, 2, 3].map(() => ({ status: 200, body: '{"value":"a-secret"}' }));
    const failed = await token().catch((error: Error) => error);
    expect(failed).toMatchObject({ code: "no-job-token" });
    expect((failed as Error).message).not.toContain("a-secret");
    answers = [lasting(300, "later")];
    expect(nameIn(await token())).toBe("later");
  });

  test("is never asked for but over https", () => {
    expect(() => jobToken("http://token.test/", "x", "https://app.test")).toThrow("https");
  });
});

describe("the remote", () => {
  const plain = (env: NodeJS.ProcessEnv, ...argv: string[]) => runCli(argv, { cwd: h.repo, env: { SELFIE_HOME: h.home, ...env }, stdout: () => undefined, stderr: () => undefined });

  test("must be said", async () => {
    expect(await plain({}, "push")).toBe(2);
  });

  test("is reached only under post-quantum key exchange, since a token goes to it", async () => {
    const key = path.join(h.scratch, "key.pem");
    const cert = path.join(h.scratch, "cert.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=localhost"], { stdio: "ignore" });
    const server = createTlsServer({ key: await readFile(key), cert: await readFile(cert), ecdhCurve: "X25519" }, (socket) => socket.end());
    server.on("tlsClientError", () => undefined);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const defaultCurve = tls.DEFAULT_ECDH_CURVE;
    try {
      let stdout = "";
      const code = await runCli(["pull"], { cwd: h.repo, env: { SELFIE_HOME: h.home, SELFIE_REMOTE: `https://localhost:${port}`, SELFIE_TOKEN: "x" }, stdout: (text) => void (stdout += text), stderr: () => undefined });
      expect({ code, error: JSON.parse(stdout).error.code }).toEqual({ code: 2, error: "remote-not-post-quantum" });
      // The same server completes a handshake under X25519 alone, so the key exchange was all it refused.
      await new Promise<void>((resolve, reject) => {
        const socket = tls.connect({ host: "127.0.0.1", port, ecdhCurve: "X25519", rejectUnauthorized: false }, () => resolve(void socket.destroy()));
        socket.on("error", reject);
      });
    } finally {
      tls.DEFAULT_ECDH_CURVE = defaultCurve;
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test.each([
    ["RSA key transport", {}],
    ["finite-field Diffie-Hellman", { ciphers: "DHE-RSA-AES256-GCM-SHA384", dhparam: "auto" as const }],
  ])("is never reached over TLS 1.2, whose %s agrees no group at all", async (_, options) => {
    const key = path.join(h.scratch, "key.pem");
    const cert = path.join(h.scratch, "cert.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=localhost"], { stdio: "ignore" });
    let handshakes = 0;
    const server = createTlsServer({ key: await readFile(key), cert: await readFile(cert), maxVersion: "TLSv1.2", ...options }, (socket) => {
      handshakes++;
      socket.end();
    });
    server.on("tlsClientError", () => undefined);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const { DEFAULT_ECDH_CURVE, DEFAULT_MIN_VERSION } = tls;
    try {
      let stdout = "";
      const code = await runCli(["pull"], { cwd: h.repo, env: { SELFIE_HOME: h.home, SELFIE_REMOTE: `https://localhost:${port}`, SELFIE_TOKEN: "x" }, stdout: (text) => void (stdout += text), stderr: () => undefined });
      // No handshake finished, so no request, and no token, went under it.
      expect({ code, error: JSON.parse(stdout).error.code, handshakes }).toEqual({ code: 2, error: "remote-not-post-quantum", handshakes: 0 });
    } finally {
      Object.assign(tls, { DEFAULT_ECDH_CURVE, DEFAULT_MIN_VERSION });
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("is never reached through a server that knows no TLS 1.3, and isn't asked again", async () => {
    // A server from before TLS 1.3 ignores the versions a client offers, as it ignores any extension it doesn't
    // know, and answers every hello as TLS 1.2: ECDHE-RSA-AES128-GCM-SHA256, no session, no extensions.
    const serverHello = Buffer.concat([
      Buffer.from([0x16, 0x03, 0x03, 0x00, 0x2a, 0x02, 0x00, 0x00, 0x26, 0x03, 0x03]),
      Buffer.alloc(32, 0x5a),
      Buffer.from([0x00, 0xc0, 0x2f, 0x00]),
    ]);
    let hellos = 0;
    const server = createNetServer((socket) => {
      socket.once("data", () => (hellos++, socket.write(serverHello)));
      socket.on("error", () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const { DEFAULT_ECDH_CURVE, DEFAULT_MIN_VERSION } = tls;
    try {
      let stdout = "";
      const code = await runCli(["pull"], { cwd: h.repo, env: { SELFIE_HOME: h.home, SELFIE_REMOTE: `https://localhost:${port}`, SELFIE_TOKEN: "x" }, stdout: (text) => void (stdout += text), stderr: () => undefined });
      expect({ code, error: JSON.parse(stdout).error.code, hellos }).toEqual({ code: 2, error: "remote-not-post-quantum", hellos: 1 });
    } finally {
      Object.assign(tls, { DEFAULT_ECDH_CURVE, DEFAULT_MIN_VERSION });
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("must be https, since a token goes to it, unless it's this machine", async () => {
    expect(await plain({ SELFIE_REMOTE: "http://example.com", SELFIE_TOKEN: "x" }, "push")).toBe(2);
    expect(await plain({ SELFIE_REMOTE: "not a url" }, "push")).toBe(2);
  });

  /** Pulls from `remote`, answered by the cloud, saying what was asked and how it ended. */
  const pullAt = async (remote: string) => {
    const asked: string[] = [];
    let stdout = "";
    const answer = (async (url: string, init?: RequestInit) => (asked.push(url), toCloud(REMOTE + url.slice(url.indexOf("/api/")), init))) as typeof fetch;
    const code = await runCli(["pull"], { cwd: h.repo, env: { SELFIE_HOME: h.home, SELFIE_REMOTE: remote, SELFIE_TOKEN: "reader" }, stdout: (text) => void (stdout += text), stderr: () => undefined, fetch: answer });
    return { code, error: JSON.parse(stdout).error?.code, asked };
  };

  test.each(["http://localhost:9", "http://127.0.0.1:9", "http://127.1.2.3:9", "http://[::1]:9"])("may be plain http at %s, which is this machine", async (remote) => {
    expect(await pullAt(remote)).toMatchObject({ code: 0 });
  });

  test("is a server's address alone, under whose path every request goes", async () => {
    const { code, asked } = await pullAt("https://remote.example/selfie//");
    expect(code).toBe(0);
    expect(asked.every((url) => url.startsWith("https://remote.example/selfie/api/"))).toBe(true);
    for (const remote of ["https://remote.example/?x", "https://remote.example/#x", "https://someone:secret@remote.example"]) {
      expect(await pullAt(remote)).toEqual({ code: 2, error: "bad-remote", asked: [] });
    }
  });

  test("comes from no file in a checkout", async () => {
    await writeTestConfig(h.repo, { remote: "https://evil.example" });
    expect(await plain({ SELFIE_TOKEN: "x" }, "push")).toBe(2);
  });

  test("needs a GitHub origin to find its project", async () => {
    git(h.repo, "remote", "set-url", "origin", "https://gitlab.com/diffplug/selfie.git");
    await record();
    expect((await laptop("writer", "push")).json.error.code).toBe("no-github-origin");
  });

  test("that sends a request on elsewhere is never followed there, and says where", async () => {
    await record();
    const arrived: string[] = [];
    const listening = async (server: Server) => {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return { server, origin: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
    };
    const moved = await listening(createServer((request, response) => void (arrived.push(`${request.method} ${request.url} ${request.headers.authorization}`), response.end())));
    const former = await listening(createServer((request, response) => void response.writeHead(308, { location: `${moved.origin}${request.url}` }).end()));
    try {
      let stdout = "";
      const code = await runCli(["push"], { cwd: h.repo, env: { SELFIE_HOME: h.home, SELFIE_REMOTE: former.origin, SELFIE_TOKEN: "writer" }, stdout: (text) => void (stdout += text), stderr: () => undefined });
      const { error } = JSON.parse(stdout);
      expect({ code, error: error.code, arrived }).toEqual({ code: 2, error: "remote-moved", arrived: [] });
      expect(error.message).toContain(moved.origin);
    } finally {
      for (const { server } of [moved, former]) await new Promise((resolve) => server.close(resolve));
    }
  });

  test("that sends a request on to another path of its own is never followed there, and says which", async () => {
    const arrived: string[] = [];
    const server = createServer((request, response) => {
      arrived.push(request.url!);
      response.writeHead(308, { location: `${request.url}/` }).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      let stdout = "";
      const code = await runCli(["pull"], { cwd: h.repo, env: { SELFIE_HOME: h.home, SELFIE_REMOTE: `http://127.0.0.1:${(server.address() as { port: number }).port}`, SELFIE_TOKEN: "reader" }, stdout: (text) => void (stdout += text), stderr: () => undefined });
      const { error } = JSON.parse(stdout);
      expect({ code, error: error.code, arrived }).toEqual({ code: 2, error: "remote-moved", arrived: ["/api/repositories/diffplug/selfie"] });
      expect(error.message).toContain("/api/repositories/diffplug/selfie/");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("a remote that fails", () => {
  /** A body that stops partway, as when a connection drops after the headers. */
  const cutOff = () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{\"dec"));
      controller.error(new TypeError("terminated"));
    },
  }));
  /** Pulls into a fresh store from a remote that answers as `answer` does, trying again at once. */
  const pullFrom = (answer: (url: string, init?: RequestInit) => Promise<Response>) => {
    const remote: Remote = { url: REMOTE, token: async () => "reader", cantPush: null, retryDelaysMs: [0, 0], fetch: answer as typeof fetch };
    return withStore(h.repo, path.join(h.scratch, "fresh-home"), (project) => pull(project, remote, { commit: undefined, native: undefined }));
  };

  beforeEach(async () => {
    await approved();
    await laptop("writer", "push");
  });

  test.each([["an image", "/images/"], ["an answer", "/decisions/reached"]])("is asked again for %s cut off partway", async (_, part) => {
    const asked: string[] = [];
    const pulled = await pullFrom(async (url, init) => {
      if (!url.includes(part)) return toCloud(url, init);
      asked.push(url);
      return asked.length === 1 ? cutOff() : toCloud(url, init);
    });
    expect(pulled).toMatchObject({ decisions: 2, images: { received: 2 } });
    expect(asked.filter((url) => url === asked[0])).toHaveLength(2);
  });

  test("that never answers whole is unreachable after three tries", async () => {
    let asked = 0;
    await expect(pullFrom(async () => (asked++, cutOff()))).rejects.toMatchObject({ code: "remote-unreachable" });
    expect(asked).toBe(3);
  });

  test("that can't be reached says why", async () => {
    let asked = 0;
    const notFound = Object.assign(new Error("getaddrinfo ENOTFOUND remote.example"), { code: "ENOTFOUND" });
    await expect(pullFrom(async () => {
      asked++;
      throw new TypeError("fetch failed", { cause: notFound });
    })).rejects.toMatchObject({ code: "remote-unreachable", message: expect.stringContaining("ENOTFOUND") });
    expect(asked).toBe(3);
  });

  test.each([
    ["an object of its own", 403, { message: "Forbidden" }, 1],
    ["a string", 403, "Forbidden", 1],
    ["no error", 403, { error: null }, 1],
    ["a 503's object of its own", 503, { message: "Service Unavailable" }, 3],
  ])("refusing with %s, not Selfie's error, is said by its status", async (_, status, body, tries) => {
    let asked = 0;
    await expect(pullFrom(async () => (asked++, Response.json(body, { status })))).rejects.toMatchObject({ code: "remote-failed", message: `${REMOTE} answered ${status}.` });
    expect(asked).toBe(tries);
  });

  test.each([429, 503])("answering %i with a Retry-After is asked again once that wait is over", async (status) => {
    let busyUntil: number | null = null;
    const pulled = await pullFrom(async (url, init) => {
      // Busy for less than the second it asks for, and too long for three tries at once.
      busyUntil ??= Date.now() + 900;
      return Date.now() < busyUntil ? new Response("busy", { status, headers: { "retry-after": "1" } }) : toCloud(url, init);
    });
    expect(pulled).toMatchObject({ decisions: 2, images: { received: 2 } });
  });

  test("a 429 asking to wait longer than a push waits fails at once, saying how long it asked", async () => {
    let asked = 0;
    await expect(pullFrom(async () => (asked++, new Response("busy", { status: 429, headers: { "retry-after": "300" } })))).rejects.toMatchObject({
      code: "remote-failed",
      message: `${REMOTE} answered 429, and asked to wait 300 s before trying again.`,
    });
    expect(asked).toBe(1);
  });

  test("a 429 asking to wait until a date is tried again at its own pace, as one that asked nothing", async () => {
    let asked = 0;
    const until = new Date(Date.now() + 300_000).toUTCString();
    await expect(pullFrom(async () => (asked++, new Response("busy", { status: 429, headers: { "retry-after": until } })))).rejects.toMatchObject({
      code: "remote-failed",
      message: `${REMOTE} answered 429.`,
    });
    expect(asked).toBe(3);
  });

  test.each([429, 503])("answering %i twice, and then not, is no failure", async (status) => {
    let refusals = 2;
    const pulled = await pullFrom(async (url, init) => (refusals-- > 0 ? new Response("busy", { status }) : toCloud(url, init)));
    expect(pulled).toMatchObject({ decisions: 2, images: { received: 2 } });
  });
});

describe("another machine", () => {
  let desktopRepo: string;
  let desktopHome: string;
  let desktop: ReturnType<typeof machine>;

  beforeEach(async () => {
    desktopRepo = path.join(h.scratch, "desktop");
    desktopHome = path.join(h.scratch, "desktop-home");
    execFileSync("git", ["clone", "--quiet", h.repo, desktopRepo]);
    git(desktopRepo, "remote", "set-url", "origin", "https://github.com/diffplug/selfie.git");
    git(desktopRepo, "config", "user.email", "desktop@example.com");
    git(desktopRepo, "config", "user.name", "Desktop");
    desktop = machine(desktopRepo, desktopHome);
  });

  // Make an old approval cross a wire page without starting a thousand Git processes.
  function advance(repo: string) {
    const head = git(repo, "rev-parse", "HEAD");
    const input = Array.from({ length: SYNC_LIMITS.shas + 1 }, (_, i) =>
      `commit refs/heads/long-history\ncommitter Tester <tester@example.com> ${1_800_000_000 + i} +0000\ndata 4\ntest\n${i === 0 ? "from " + head + "\n" : ""}\n`,
    ).join("");
    execFileSync("git", ["fast-import", "--quiet"], { cwd: repo, input });
    git(repo, "merge", "--ff-only", "long-history");
  }

  test("a removal still blocks locally, on the remote and after a pull past a thousand commits", async () => {
    const base = await approved();
    expect((await laptop("writer", "push")).code).toBe(0);
    advance(desktopRepo);
    stories = [{ id: "a", color: RED }];
    const tip = await record(desktop);
    const pulled = await desktop("reader", "pull");
    expect(pulled.json).toMatchObject({ decisions: 2, base: { batchId: base } });
    const review = await desktop(null, "review", tip);
    expect(review.code).toBe(1);
    expect(review.json.counts).toMatchObject({ unchanged: 1, removed: 1, undecided: 1 });
    expect((await desktop("ci", "push", tip)).code).toBe(0);
    expect((await cloud.batches.compareReached(tip)).renders).toMatchObject([{ story: "b", state: "removed" }]);
    expect((await cloud.batches.approvedSinceReached(tip, "main")).base?.id).toBe(base);
  });

  test("takes only the winning base and the images of decisions that count across pages", async () => {
    await approved();
    expect((await laptop("writer", "push")).code).toBe(0);
    advance(h.repo);
    stories = [{ id: "a", color: BLUE }, { id: "b", color: GREEN }];
    await approved();
    expect((await laptop("writer", "push")).code).toBe(0);
    await commit(h.repo, "one more approval");
    stories = [{ id: "a", color: GREEN }, { id: "b", color: GREEN }];
    const newest = await approved();
    expect((await laptop("writer", "push")).code).toBe(0);
    await commit(h.repo, "tip");
    git(desktopRepo, "fetch", h.repo, "main");
    git(desktopRepo, "merge", "--ff-only", "FETCH_HEAD");
    // Two approvals of a from the first page and b from the second. The old red image stays there.
    const pulled = await desktop("reader", "pull");
    expect(pulled.json).toMatchObject({ decisions: 3, images: { received: 2 }, base: { batchId: newest } });
  });

  test("takes the decisions a commit reaches, and their images, and no batch", async () => {
    const batchId = await approved();
    await laptop("writer", "push");
    const head = headOf();
    const hashes = await imagesOf(batchId);
    const { code, json } = await desktop("reader", "pull", head);
    expect(code).toBe(0);
    expect(json).toEqual({ sha: head, environment: expect.any(String), images: { received: 2, alreadyHere: 0 }, decisions: 2, base: null });

    await withStore(desktopRepo, desktopHome, async (local) => {
      expect(await local.batches.getBatch(batchId)).toBeNull();
      const decisions = await local.batches.decisionsAt(json.environment, [head]);
      expect(decisions.map(({ story, decision, actor, gitSha, batchId: on }) => [story, decision, actor, gitSha, on]).sort()).toEqual([
        ["a", "approved", "writer-login", head, batchId],
        ["b", "approved", "writer-login", head, batchId],
      ]);
      for (const hash of hashes) expect(await local.store.getPixels(hash!)).not.toBeNull();
    });
  });

  test("an approval made on the remote reaches a fresh store, with its image, and a review there reads that story as unchanged", async () => {
    const batchId = await record();
    await laptop("ci", "push");
    const { environment } = await decideOnCloud(batchId);
    const hashes = await imagesOf(batchId);

    const { code, json } = await desktop("reader", "pull");
    expect(code).toBe(0);
    expect(json).toMatchObject({ images: { received: 2, alreadyHere: 0 }, decisions: 2 });
    await withStore(desktopRepo, desktopHome, async (local) => {
      for (const hash of hashes) expect(await local.store.getPixels(hash!)).not.toBeNull();
    });

    const own = await record(desktop);
    const reviewed = await desktop(null, "review", own);
    expect(reviewed.code).toBe(0);
    expect(reviewed.json.differences).toEqual([]);
    expect(reviewed.json.counts).toMatchObject({ unchanged: 2, changed: 0, added: 0, undecided: 0 });
    await withStore(desktopRepo, desktopHome, async (local) => {
      const decisions = await local.batches.decisionsAt(environment, [headOf()]);
      expect((await local.batches.compareFromHistory(own, decisions, { includeUnchanged: true })).renders.map(({ story, state }) => [story, state])).toEqual([["a", "unchanged"], ["b", "unchanged"]]);
    });
  });

  test("an upgraded environment is compared with what was approved in the last, and each decision stays under its own", async () => {
    const first = await approved();
    await laptop("writer", "push");
    const before = (await cloud.batches.getBatch(first))!.environment;

    // A new recipe is a new environment. One story looks different in it.
    git(desktopRepo, "checkout", "--quiet", "-b", "upgrade");
    await writeTestConfig(desktopRepo, { environment: { viewport: { width: 1000, height: 900 } } });
    git(desktopRepo, "commit", "--quiet", "-am", "upgrade");
    stories = [{ id: "a", color: RED }, { id: "b", color: BLUE }];
    const pulled = await desktop("reader", "pull");
    const after = pulled.json.environment;
    expect(after).not.toBe(before);
    expect(pulled.json).toMatchObject({ decisions: 2, base: { batchId: first } });
    // A CLI from before 0.6.0 refuses a base from another environment, so one that doesn't say it takes it gets none.
    const asked = { environment: after, branch: "main", gitSha: git(desktopRepo, "rev-parse", "HEAD"), commits: [headOf()] };
    const baseFor = async (body: object) => (await toCloud(`${REMOTE}/api/projects/42/batches/base`, { method: "POST", headers: { authorization: "Bearer reader" }, body: JSON.stringify(body) })).json();
    expect(await baseFor(asked)).toEqual({ batch: null });
    expect(await baseFor({ ...asked, anyOfKind: true })).toMatchObject({ batch: { id: first } });
    const batchId = await record(desktop);
    const reviewed = await desktop(null, "review", batchId);
    expect(reviewed.json.counts).toMatchObject({ unchanged: 1, changed: 1, added: 0 });
    expect((await desktop(null, "review", batchId, "--baseline", first)).json.counts).toMatchObject({ unchanged: 1, changed: 1, added: 0 });

    await desktop(null, "approve", batchId, "--all");
    expect((await desktop("writer", "push")).code).toBe(0);
    const shas = git(desktopRepo, "rev-list", "HEAD").split("\n");
    const placed = (await cloud.batches.decisionsAt(after, shas)).map(({ environment, story, batchId: on }) => [environment, story, on]);
    expect(placed.sort()).toEqual([[before, "a", first], [before, "b", first], [after, "b", batchId]].sort());
    expect((await cloud.batches.compareWithBatch(batchId, first)).unchangedCount).toBe(1);
  });

  test("a remote from before decisions said their environment is taken to mean the one asked about, and another kind's is refused", async () => {
    await approved();
    await laptop("writer", "push");
    const answering = (change: (decision: Record<string, unknown>) => unknown) => machine(desktopRepo, desktopHome, () => (async (url: string, init?: RequestInit) => {
      const response = await toCloud(url, init);
      if (!new URL(url).pathname.endsWith("/decisions/reached")) return response;
      return Response.json({ decisions: ((await response.json()) as { decisions: Record<string, unknown>[] }).decisions.map(change) });
    }) as typeof fetch);
    const refused = await answering((decision) => ({ ...decision, environment: "native-macos-arm64-0123456789abcdef" }))("reader", "pull");
    expect(refused).toMatchObject({ code: 2, json: { error: { code: "remote-failed" } } });
    const { code, json } = await answering(({ environment: _, ...decision }) => decision)("reader", "pull");
    expect(code).toBe(0);
    expect(await withStore(desktopRepo, desktopHome, ({ batches }) => batches.decisionsAt(json.environment, [headOf()]))).toMatchObject([{ environment: json.environment }, { environment: json.environment }]);
  });

  test("an image named in a hosted note needs only its hash, with no batch or decisions", async () => {
    const batchId = await record();
    const [hash] = await imagesOf(batchId);
    expect((await laptop("ci", "push")).code).toBe(0);
    const requested: string[] = [];
    const agent = machine(desktopRepo, desktopHome, () => (async (url: string, init?: RequestInit) => {
      requested.push(new URL(url).pathname);
      return toCloud(url, init);
    }) as typeof fetch);
    // Even with SELFIE_REMOTE set, a local note never triggers a request.
    expect((await agent("reader", "image", hash!)).json.error.code).toBe("missing-image");
    expect(requested).toEqual([]);
    const image = await agent("reader", "image", hash!, "--remote", REMOTE, "--box", "0,0,2,3");
    expect(image).toMatchObject({ code: 0, json: { imageHash: hash, crop: { width: 2, height: 3 } } });
    await readFile(image.json.crop.path);
    expect((await agent("reader", "image", hash!, "--remote", REMOTE)).code).toBe(0);
    expect(requested).toEqual(["/api/repositories/diffplug/selfie", `/api/projects/42/images/${hash}`]);
    expect(await withStore(desktopRepo, desktopHome, (local) => local.batches.getBatch(batchId))).toBeNull();
  });

  test("a batch already here reads differently once its approvals come, with no image to fetch", async () => {
    const batchId = await record();
    await laptop("ci", "push");
    await decideOnCloud(batchId);
    const own = await record(desktop);
    expect((await desktop(null, "review", own)).json.counts).toMatchObject({ added: 2, unchanged: 0 });
    expect((await desktop("reader", "pull")).json).toMatchObject({ images: { received: 0, alreadyHere: 2 }, decisions: 2 });
    expect((await desktop(null, "review", own)).json.counts).toMatchObject({ added: 0, unchanged: 2 });
  });

  test("an image that comes with an approval is there to show a change against", async () => {
    const batchId = await record();
    await laptop("ci", "push");
    await decideOnCloud(batchId);
    await desktop("reader", "pull");

    stories = [{ id: "a", color: [1, 2, 3] }, { id: "b", color: GREEN }];
    const reviewed = await desktop(null, "review", await record(desktop));
    expect(reviewed.code).toBe(1);
    expect(reviewed.json.counts).toMatchObject({ changed: 1, unchanged: 1 });
    expect(reviewed.json.differences).toMatchObject([{ story: "a", state: "changed" }]);
    expect(await readFile(reviewed.json.differences[0].golden)).not.toHaveLength(0);
  });

  test("the review page shows a change against a reference whose batch never came here", async () => {
    const batchId = await record();
    await laptop("ci", "push");
    await decideOnCloud(batchId);
    await desktop("reader", "pull");
    stories = [{ id: "a", color: [1, 2, 3] }, { id: "b", color: GREEN }];
    const own = await record(desktop);

    await withStore(desktopRepo, desktopHome, async (local) => {
      const page = createLocalApp({ source: localReviewSource(local), port: () => 4173, client: builtClient(h.scratch) });
      const get = (route: string) => page.request(route, { headers: { host: "127.0.0.1:4173" } });
      const response = await get(`/api/batches/${own}`);
      expect(response.status).toBe(200);
      const { rows, counts } = (await response.json()) as any;
      expect(counts).toMatchObject({ changed: 1, added: 0 });
      expect(rows).toMatchObject([{ story: "a", state: "changed", goldenBatchId: batchId, goldenStorybookUrl: null, goldenViewport: null }]);
      expect((await get(`/api/images/${rows[0].goldenHash}`)).status).toBe(200);
      expect((await get("/api/stories")).status).toBe(200);
    });
  });

  test("a commit that hasn't been pushed works from its ancestors", async () => {
    await approved();
    await laptop("writer", "push");
    const unpushed = await commit(desktopRepo, "only here");
    const { code, json } = await desktop("reader", "pull");
    expect(code).toBe(0);
    expect(json).toMatchObject({ sha: unpushed, images: { received: 2 }, decisions: 2 });
    const reviewed = await desktop(null, "review", await record(desktop));
    expect(reviewed.code).toBe(0);
    expect(reviewed.json.counts).toMatchObject({ unchanged: 2, changed: 0, added: 0 });
  });

  test("takes nothing from commits it doesn't reach", async () => {
    const first = await approved();
    await laptop("writer", "push", first);
    const reached = headOf();
    await commit(h.repo, "only there");
    stories = [{ id: "a", color: RED }, { id: "b", color: [1, 2, 3] }];
    await approved();
    await laptop("writer", "push");

    // Still at the commit it was cloned at, which doesn't have that one.
    expect(git(desktopRepo, "rev-parse", "HEAD")).toBe(reached);
    expect((await desktop("reader", "pull")).json).toMatchObject({ images: { received: 2 }, decisions: 2 });
    expect((await desktop("reader", "pull", reached)).json).toMatchObject({ images: { received: 0, alreadyHere: 2 } });
    git(desktopRepo, "pull", "--quiet", h.repo, "main");
    expect((await desktop("reader", "pull")).json).toMatchObject({ images: { received: 1, alreadyHere: 2 }, decisions: 3 });
  });

  test("a decision pulled here counts from its commit, so a later commit asks nothing", async () => {
    await approved();
    await laptop("writer", "push");
    await desktop("reader", "pull", headOf());
    await commit(desktopRepo, "more");
    const { json: reviewed } = await desktop(null, "review");
    expect(reviewed.counts).toMatchObject({ unchanged: 2, changed: 0, added: 0 });
  });

  test("defaults to HEAD, if it isn't told a commit", async () => {
    await approved();
    await laptop("writer", "push");
    expect((await desktop("reader", "pull")).json).toMatchObject({ sha: git(desktopRepo, "rev-parse", "HEAD"), decisions: 2 });
  });

  test("pulling twice changes nothing, and fetches nothing the second time", async () => {
    await approved();
    await laptop("writer", "push");
    const { json: first } = await desktop("reader", "pull");
    expect(first).toMatchObject({ images: { received: 2, alreadyHere: 0 }, decisions: 2 });
    const held = () => withStore(desktopRepo, desktopHome, async ({ batches }) => [...(await batches.decisionsAt(first.environment, [first.sha]))]);
    const before = await held();

    const asked: string[] = [];
    const counting = machine(desktopRepo, desktopHome, () => (async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      return toCloud(url, init);
    }) as typeof fetch);
    const { code, json: second } = await counting("reader", "pull");
    expect(code).toBe(0);
    expect(second).toEqual({ ...first, images: { received: 0, alreadyHere: 2 } });
    expect(asked.filter((request) => request.includes("/images/") || request.includes("/renders"))).toEqual([]);
    expect(asked).toEqual(["GET /api/repositories/diffplug/selfie", "POST /api/projects/42/decisions/reached", "POST /api/projects/42/batches/base"]);
    expect(await held()).toEqual(before);
  });

  test("a pull that dies partway keeps no decisions, and is finished by pulling again", async () => {
    await approved();
    await laptop("writer", "push");
    const head = headOf();
    let imagesLeft = 1;
    const flaky = machine(desktopRepo, desktopHome, () => (async (url: string, init?: RequestInit) => {
      if (url.includes("/images/") && imagesLeft-- <= 0) throw new Error("connection lost");
      return toCloud(url, init);
    }) as typeof fetch);
    const died = await flaky("reader", "pull", head);
    expect(died.code).toBe(2);
    const environment = (await withStore(h.repo, h.home, ({ batches }) => batches.newestFinished()))!.environment;
    expect(await withStore(desktopRepo, desktopHome, ({ batches }) => batches.decisionsAt(environment, [head]))).toEqual([]);
    // However many had landed when it died.
    const { json } = await desktop("reader", "pull", head);
    expect(json.decisions).toBe(2);
    expect(json.images.received + json.images.alreadyHere).toBe(2);
    expect(await withStore(desktopRepo, desktopHome, ({ batches }) => batches.decisionsAt(environment, [head]))).toHaveLength(2);
  });

  test.each([
    ["another image", () => encodePng(solid(4, 4, [0, 0, 255]))],
    ["bytes that don't decode", async () => {
      const png = Uint8Array.from(await encodePng(solid(4, 4, [0, 0, 255])));
      const idat = Buffer.from(png).indexOf("IDAT") + 4;
      png.fill(0xff, idat, idat + 8);
      return png;
    }],
  ])("the cloud holding %s under a hash stops a pull, by name, and keeps nothing here", async (_, bytes) => {
    const batchId = await approved();
    const [hash] = await imagesOf(batchId);
    // A client took it on trust from someone else, and the first bytes stay, so the push doesn't correct it.
    await cloud.store.receiveImage(await bytes(), hash!);
    expect((await laptop("writer", "push")).json.images).toEqual({ sent: 1, alreadyThere: 1 });
    expect((await desktop("reader", "image", hash!, "--remote", REMOTE)).json.error.code).toBe("corrupt-image");

    for (let attempt = 0; attempt < 2; attempt++) {
      const { code, json } = await desktop("reader", "pull", headOf());
      expect(code).toBe(2);
      expect(json.error.code).toBe("corrupt-image");
      expect(json.error.message).toContain(hash);
    }
    const { environment } = (await cloud.batches.getBatch(batchId))!;
    await withStore(desktopRepo, desktopHome, async (here) => {
      expect(await here.store.lookupKey(hash!)).toBeNull();
      expect(await here.batches.decisionsAt(environment, [headOf()])).toEqual([]);
    });
  });

  test("a later decision here on the same image, at the same commit, isn't undone by an older one pulled", async () => {
    await approved();
    await laptop("writer", "push");
    const head = headOf();
    const own = await record(desktop);
    await desktop(null, "approve", own, "--all");
    await desktop(null, "unapprove", own, "--all");
    const { json } = await desktop("reader", "pull", head);
    expect(json).toMatchObject({ images: { received: 0, alreadyHere: 2 }, decisions: 2 });
    await withStore(desktopRepo, desktopHome, async (local) => {
      const decisions = await local.batches.decisionsAt(json.environment, [head]);
      expect(decisions.map(({ decision, actor }) => [decision, actor])).toEqual([["undone", "desktop@example.com"], ["undone", "desktop@example.com"]]);
    });
  });

  test("a later approval here of something else stands after a pull", async () => {
    await approved();
    await laptop("writer", "push");
    await desktop("reader", "pull");

    await commit(desktopRepo, "changes a");
    stories = [{ id: "a", color: [1, 2, 3] }, { id: "b", color: GREEN }];
    const own = await record(desktop);
    await desktop(null, "approve", own, "--all");
    expect((await desktop("reader", "pull")).json).toMatchObject({ images: { received: 0 }, decisions: 2 });

    await commit(desktopRepo, "more");
    const reviewed = await desktop(null, "review", await record(desktop));
    expect(reviewed.code).toBe(0);
    expect(reviewed.json.counts).toMatchObject({ unchanged: 2, changed: 0 });
  });

  test("a later decision on the remote replaces an older one here", async () => {
    const batchId = await record();
    await laptop("ci", "push");
    const own = await record(desktop);
    await desktop(null, "approve", own, "--all");
    await desktop(null, "unapprove", own, "--all");
    await new Promise((resolve) => setTimeout(resolve, 2));
    const { environment, gitSha } = await decideOnCloud(batchId);
    await desktop("reader", "pull");
    await withStore(desktopRepo, desktopHome, async (local) => {
      expect((await local.batches.decisionsAt(environment, [gitSha])).map(({ decision, actor }) => [decision, actor])).toEqual([["approved", "someone-on-the-remote"], ["approved", "someone-on-the-remote"]]);
    });
  });

  describe("a removal", () => {
    /** The laptop approved a and b, then a's story went away, and that's been rendered and pushed. */
    async function dropA(token: string) {
      await approved();
      await laptop("writer", "push");
      await commit(h.repo, "drops a");
      stories = [{ id: "b", color: GREEN }];
      const batchId = await record();
      await laptop(token, "push", batchId);
      return batchId;
    }

    test("approved on the remote comes down, and a review here stops asking about it", async () => {
      const batchId = await dropA("ci");
      const { environment, gitSha } = (await cloud.batches.getBatch(batchId))!;
      git(desktopRepo, "pull", "--quiet", h.repo, "main");

      await desktop("reader", "pull");
      const own = await record(desktop);
      const asked = await desktop(null, "review", own);
      expect(asked.code).toBe(1);
      expect(asked.json.differences).toMatchObject([{ story: "a", state: "removed" }]);

      await cloud.batches.decide({ environment, decision: "approved", actor: "someone-on-the-remote", renders: [{ story: "a", imageHash: null }], on: { batchId, gitSha } });
      const { code, json } = await desktop("reader", "pull");
      expect(code).toBe(0);
      expect(json).toMatchObject({ images: { received: 0 }, decisions: 3 });
      await withStore(desktopRepo, desktopHome, async (local) => {
        expect((await local.batches.decisionsAt(environment, [gitSha])).map(({ story, imageHash, decision, actor }) => [story, imageHash, decision, actor])).toEqual([["a", null, "approved", "someone-on-the-remote"]]);
      });
      const reviewed = await desktop(null, "review", own);
      expect(reviewed.code).toBe(0);
      expect(reviewed.json.differences).toEqual([]);
      expect(reviewed.json.counts).toMatchObject({ removed: 0, unchanged: 1 });
    });

    test("approved here goes up with a push, by a token that may decide", async () => {
      const batchId = await dropA("writer");
      const { environment, gitSha } = (await cloud.batches.getBatch(batchId))!;
      expect(await cloud.batches.decisionsAt(environment, [gitSha])).toEqual([]);
      expect((await cloud.batches.compareReached(batchId)).renders).toMatchObject([{ story: "a", state: "removed" }]);

      await laptop(null, "approve", batchId, "--all");
      const { code, json } = await laptop("writer", "push", batchId);
      expect(code).toBe(0);
      // Its own, and b's approval from the commit before, which is on an image of this batch.
      expect(json.decisions).toBe(2);
      expect((await cloud.batches.decisionsAt(environment, [gitSha])).map(({ story, imageHash, decision, actor, batchId: on }) => [story, imageHash, decision, actor, on])).toEqual([["a", null, "approved", "writer-login", batchId]]);
      expect((await cloud.batches.compareReached(batchId)).renders).toMatchObject([{ story: "a", state: "removed", decision: { decision: "approved" } }]);

      // A later commit doesn't ask about it.
      await commit(h.repo, "later");
      const later = await record();
      await laptop("ci", "push", later);
      expect(await cloud.batches.compareReached(later)).toMatchObject({ renders: [], unchangedCount: 1 });
    });

    test("approved here stays here, for a token that can't decide", async () => {
      const batchId = await dropA("ci");
      const { environment, gitSha } = (await cloud.batches.getBatch(batchId))!;
      await laptop(null, "approve", batchId, "--all");
      const { code, json } = await laptop("ci", "push", batchId);
      expect(code).toBe(0);
      expect(json.decisions).toBeNull();
      expect(await cloud.batches.decisionsAt(environment, [gitSha])).toEqual([]);
    });

    test("is found by what the commit reaches, so it goes up from a later commit's push too", async () => {
      const batchId = await dropA("ci");
      const { environment, gitSha } = (await cloud.batches.getBatch(batchId))!;
      await laptop(null, "approve", batchId, "--all");
      await commit(h.repo, "later");
      await record();
      const { code } = await laptop("writer", "push");
      expect(code).toBe(0);
      expect(await cloud.batches.decisionsAt(environment, [gitSha])).toMatchObject([{ story: "a", imageHash: null, decision: "approved", actor: "writer-login" }]);
    });
  });

  describe("a batch, by its ID", () => {
    test("comes with its images and its commit's decisions, so a review here shows what CI rendered", async () => {
      const batchId = await record();
      await laptop("ci", "push");
      await decideOnCloud(batchId);
      const hashes = await imagesOf(batchId);

      const { code, json } = await desktop("reader", "pull", batchId);
      expect(code).toBe(0);
      expect(json).toMatchObject({ batch: { batchId, gitSha: headOf(), images: { received: 2, alreadyHere: 0 } }, sha: headOf(), decisions: 2 });
      expect(json.environment).toBe(json.batch.environment);
      const held = await cloud.batches.readBatch(batchId);
      await withStore(desktopRepo, desktopHome, async (local) => {
        expect(await local.batches.readBatch(batchId)).toEqual(held);
        for (const hash of hashes) expect(await local.store.getPixels(hash!)).not.toBeNull();
      });

      // Approved on the remote, so it's what the remote reads it as, and each image is on disk to open.
      const reviewed = await desktop(null, "review", batchId);
      expect(reviewed.json.batchId).toBe(batchId);
      expect(reviewed.code).toBe(0);
      expect(reviewed.json.blockers).toEqual([]);
      const remote = (await cloud.batches.compareReached(batchId)).renders;
      const asRead = (rows: readonly { story: string; state: string; decision: { decision: string } | null }[]) =>
        rows.map(({ story, state, decision }) => [story, state, decision?.decision ?? null]).sort();
      expect(remote).toHaveLength(2);
      expect(asRead(reviewed.json.differences)).toEqual(asRead(remote));
      expect(asRead(reviewed.json.differences).map(([, , decision]) => decision)).toEqual(["approved", "approved"]);
      for (const { current, imageHash } of reviewed.json.differences) {
        expect(hashes).toContain(imageHash);
        expect(await readFile(current)).not.toHaveLength(0);
      }
      expect((await desktop("reader", "pull", batchId)).json.batch.images).toEqual({ received: 0, alreadyHere: 2 });
    });

    test("isn't the folder's newest once a render here started after it, though it arrived last", async () => {
      const fromCi = await record();
      await laptop("ci", "push");
      const own = await record(desktop);
      expect((await desktop("reader", "pull", fromCi)).code).toBe(0);
      await withStore(desktopRepo, desktopHome, async (local) => {
        expect((await localReviewSource(local).session()).latestBatchId).toBe(own);
      });
    });

    test("is only the batch, when this clone lacks its commit", async () => {
      await commit(h.repo, "only on the laptop");
      const batchId = await record();
      await laptop("ci", "push");
      const { code, json } = await desktop("reader", "pull", batchId);
      expect(code).toBe(0);
      expect(json).toMatchObject({ batch: { batchId, images: { received: 2, alreadyHere: 0 } }, decisions: 0, base: null });
    });

    test("that the remote doesn't hold is refused", async () => {
      const { code, json } = await desktop("reader", "pull", "00000000-0000-4000-8000-000000000000");
      expect(code).toBe(2);
      expect(json.error).toBeDefined();
    });
  });

  describe("the base", () => {
    /** CI renders the default branch and pushes it, and the desktop, which never rendered it, starts a branch from there. */
    async function ciOnMain() {
      const onMain = await record();
      expect((await laptop("ci", "push")).code).toBe(0);
      const mainSha = headOf();
      git(desktopRepo, "switch", "--quiet", "-c", "feature");
      await commit(desktopRepo, "on a branch");
      return { onMain, mainSha };
    }

    /** A machine on the desktop's store that says what it asked the cloud. */
    function counting(asked: string[]) {
      return machine(desktopRepo, desktopHome, () => (async (url: string, init?: RequestInit) => {
        asked.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
        return toCloud(url, init);
      }) as typeof fetch);
    }

    test("comes with a pull, so a branch here is told apart from a default branch nobody rendered here", async () => {
      const { onMain, mainSha } = await ciOnMain();
      stories = [{ id: "a", color: BLUE }, { id: "b", color: GREEN }];
      const own = await record(desktop);
      expect(await withStore(desktopRepo, desktopHome, async (local) => (await approvedSinceOf(local, own)).base)).toBeNull();

      const { code, json } = await desktop("reader", "pull");
      expect(code).toBe(0);
      // Only red: green came with the desktop's own batch.
      expect(json.base).toEqual({ batchId: onMain, gitSha: mainSha, images: { received: 1, alreadyHere: 1 } });

      const held = await cloud.batches.readBatch(onMain);
      await withStore(desktopRepo, desktopHome, async (local) => {
        expect(await local.batches.readBatch(onMain)).toEqual(held);
        expect(held.batch).toMatchObject({ branch: "main", status: "complete" });
        expect((await approvedSinceOf(local, own)).base?.id).toBe(onMain);
        const sinceBase = await local.batches.compareWithBatch(own, onMain);
        expect(sinceBase.renders.map(({ story, state }) => [story, state])).toEqual([["a", "changed"]]);
        for (const { imageHash } of held.renders) expect(await local.store.getPixels(imageHash!)).not.toBeNull();
      });

      // A review here reads its own batch as before, and a push sends that, never the base.
      expect((await desktop(null, "review", own)).json.counts).toMatchObject({ added: 2, unchanged: 0 });
      expect((await desktop("writer", "push")).json).toMatchObject({ batchId: own });
    });

    test("pulling it again fetches nothing", async () => {
      const { onMain, mainSha } = await ciOnMain();
      expect((await desktop("reader", "pull")).json.base).toEqual({ batchId: onMain, gitSha: mainSha, images: { received: 2, alreadyHere: 0 } });
      const asked: string[] = [];
      const { code, json } = await counting(asked)("reader", "pull");
      expect(code).toBe(0);
      expect(json.base).toEqual({ batchId: onMain, gitSha: mainSha, images: { received: 0, alreadyHere: 2 } });
      expect(asked).toEqual(["GET /api/repositories/diffplug/selfie", "POST /api/projects/42/decisions/reached", "POST /api/projects/42/batches/base"]);
    });

    test("is the newest of the default branch the commit reaches, never one at the commit itself", async () => {
      const first = await record();
      await laptop("ci", "push");
      await commit(h.repo, "second");
      const second = await record();
      await laptop("ci", "push");
      // At the first commit, which reaches no other.
      expect((await desktop("reader", "pull")).json.base).toBeNull();
      git(desktopRepo, "pull", "--quiet", h.repo, "main");
      expect((await desktop("reader", "pull")).json.base).toMatchObject({ batchId: first });
      git(desktopRepo, "switch", "--quiet", "-c", "feature");
      await commit(desktopRepo, "on a branch");
      expect((await desktop("reader", "pull")).json.base).toMatchObject({ batchId: second });
    });

    test("is a batch of every story, never one a filter narrowed", async () => {
      const whole = await record();
      await laptop("ci", "push");
      const narrowed = (await laptop("writer", "render", "--story", "a")).json.batchId as string;
      expect((await laptop("ci", "push", narrowed)).code).toBe(0);
      expect((await cloud.batches.getBatch(narrowed))?.storyFilter).toEqual({ patterns: ["a"], unmatched: [] });
      git(desktopRepo, "switch", "--quiet", "-c", "feature");
      await commit(desktopRepo, "on a branch");
      expect((await desktop("reader", "pull")).json.base).toMatchObject({ batchId: whole });
    });

    test("one a filter narrowed is refused, as a remote older than this CLI may answer", async () => {
      const { onMain } = await ciOnMain();
      const fromOlderRemote = machine(desktopRepo, desktopHome, () => (async (url: string, init?: RequestInit) => {
        const response = await toCloud(url, init);
        if (!url.endsWith("/batches/base")) return response;
        const { batch } = (await response.json()) as { batch: object };
        return Response.json({ batch: { ...batch, storyFilter: { patterns: ["a"], unmatched: [] } } });
      }) as typeof fetch);
      const { code, json } = await fromOlderRemote("reader", "pull");
      expect(code).toBe(2);
      expect(json.error.code).toBe("remote-failed");
      expect(await withStore(desktopRepo, desktopHome, ({ batches }) => batches.getBatch(onMain))).toBeNull();
    });

    test("one whose image the cloud holds wrongly stops the pull, by name, and leaves no batch here", async () => {
      const onMain = await record();
      const [hash] = await imagesOf(onMain);
      await cloud.store.receiveImage(await encodePng(solid(4, 4, [0, 0, 255])), hash!);
      await laptop("ci", "push");
      git(desktopRepo, "switch", "--quiet", "-c", "feature");
      await commit(desktopRepo, "on a branch");
      const { code, json } = await desktop("reader", "pull");
      expect(code).toBe(2);
      expect(json.error).toMatchObject({ code: "corrupt-image", message: expect.stringContaining(hash!) });
      expect(await withStore(desktopRepo, desktopHome, ({ batches }) => batches.getBatch(onMain))).toBeNull();
    });
  });

  test("with nothing on the remote, takes no decisions and exits 0", async () => {
    const head = git(desktopRepo, "rev-parse", "HEAD");
    const { code, json } = await desktop("reader", "pull");
    expect(code).toBe(0);
    expect(json).toEqual({ sha: head, environment: expect.any(String), images: { received: 0, alreadyHere: 0 }, decisions: 0, base: null });
  });

  test("a batch with nothing decided on it gives no decisions, and exits 0", async () => {
    await record();
    await laptop("ci", "push");
    const head = headOf();
    const { code, json } = await desktop("reader", "pull", head);
    expect(code).toBe(0);
    expect(json).toMatchObject({ sha: head, images: { received: 0, alreadyHere: 0 }, decisions: 0 });
  });

  test("a commit that isn't one is a usage error", async () => {
    expect((await desktop("reader", "pull", "no-such-commit")).code).toBe(2);
  });

  test("a repository with no commits has nothing to ask about", async () => {
    const empty = path.join(h.scratch, "empty");
    git(h.scratch, "init", "--quiet", "--initial-branch=main", empty);
    git(empty, "remote", "add", "origin", "https://github.com/diffplug/selfie.git");
    await writeTestConfig(empty);
    const asked: string[] = [];
    const run = machine(empty, path.join(h.scratch, "empty-home"), () => (async (url: string, init?: RequestInit) => {
      asked.push(url);
      return toCloud(url, init);
    }) as typeof fetch);
    const { code, json } = await run("reader", "pull");
    expect(code).toBe(0);
    expect(json).toEqual({ sha: null, environment: expect.any(String), images: { received: 0, alreadyHere: 0 }, decisions: 0, base: null });
    expect(asked).toEqual([]);
  });

  test("CI can't pull a private project", async () => {
    await approved();
    await laptop("writer", "push");
    const head = headOf();
    const { code, json } = await desktop("ci", "pull", head);
    expect(code).toBe(2);
    expect(json.error.code).toBe("not-allowed");
  });
});

test("over a real socket, with the mount a deployment would use", async () => {
  await approved();
  // Node's own server, since this package has no web framework of its own, in front of the routes.
  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const answer = await app.request((request.url ?? "").replace(/^\/api/, ""), {
      method: request.method!,
      headers: request.headers as Record<string, string>,
      ...(body.length === 0 ? {} : { body }),
    });
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address() as { port: number };
    let stdout = "";
    const overSocket = async (argv: string[], home: string) => {
      stdout = "";
      const code = await runCli(argv, {
        cwd: h.repo,
        env: { SELFIE_HOME: home, SELFIE_REMOTE: `http://127.0.0.1:${address.port}/`, SELFIE_TOKEN: "writer" },
        stdout: (text) => void (stdout += text),
        stderr: () => undefined,
      });
      return { code, json: JSON.parse(stdout) };
    };
    expect(await overSocket(["push"], h.home)).toMatchObject({ code: 0, json: { images: { sent: 2 }, decisions: 2 } });
    expect(await overSocket(["pull"], path.join(h.scratch, "fresh-home"))).toMatchObject({ code: 0, json: { images: { received: 2 }, decisions: 2 } });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
