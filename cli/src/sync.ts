// Moving a batch, its images, and decisions between this store and another, through
// the routes in `selfie-ui/sync`. Every step is safe to send again, so a push or pull that dies is
// finished by running it again. See `docs/specs/sync.md`.
import https from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import tls from "node:tls";
import { chunks, environmentKind, ImageDecodeError, ImageHashMismatchError, decisionsThatCount, isBatchId, mapConcurrently, type ImagePair, type ReachedDecision, type RecordedRender, type RenderBatch, type RenderBatches } from "selfie-store";
import { SYNC_LIMITS, UPLOAD_EVENTS, type BaseAnswer, type BaseRequest, type NeededPairsPage, type ProjectAccess, type ReachedAnswer, type RendersPage, type SentDecision, type SentBatch, type SyncError } from "selfie-ui/sync-api";
import { SELFIE } from "selfie-ui/command";
import { resolveRenderSettings } from "./config.ts";
import { SelfieError } from "./errors.ts";
import { DIFF_TAG } from "selfie-ui/derived";
import { keptRecord } from "./diff.ts";
import { ancestorsOf, commitGraph, defaultBranchOf, headSha, resolveCommit } from "./git.ts";
import { normalizeOrigin } from "./paths.ts";
import { batchesAtHead, type Project } from "./project.ts";

/** How many images go at once. Each is decoded to check it, so this bounds memory, as `Store` does. */
const IMAGES_AT_ONCE = 4;

export type Fetch = typeof fetch;

/** Another store, and who to say is asking. */
export interface Remote {
  readonly url: string;
  /** Asked for each request, since GitHub Actions' own lasts minutes, and a push can take longer. */
  readonly token: () => Promise<string | null>;
  /** Why nothing can be pushed, where that's known without asking. */
  readonly cantPush: string | null;
  /** For a test that shouldn't wait. */
  readonly retryDelaysMs?: readonly number[];
  readonly fetch: Fetch;
}

/** The server said no, with a reason of its own, which is the code a caller sees. */
class RemoteError extends Error {
  override readonly name = "RemoteError";
  readonly code: string;
  /** The code the remote logged this error under, if it did. */
  readonly id: string | null;

  constructor(code: string, message: string, id: string | null = null) {
    super(message);
    this.code = code;
    this.id = id;
  }
}

/** The only key exchange a token goes under: `docs/specs/sync.md` -> Commands. */
const KEY_EXCHANGE = "X25519MLKEM768";

/**
 * The platform's `fetch`, offering only `KEY_EXCHANGE`, over TLS 1.3, since TLS 1.2 has key exchanges that
 * agree no group at all. It takes no TLS options, so this sets Node's defaults for the whole process,
 * which only a push or a pull reaches TLS in.
 */
function postQuantumFetch(): Fetch {
  try {
    tls.createSecureContext({ ecdhCurve: KEY_EXCHANGE });
  } catch {
    throw new SelfieError("node-not-post-quantum", `Node ${process.version} can't do the post-quantum key exchange ${KEY_EXCHANGE}, which a token goes under. Use Node 24.7.0 or later.`);
  }
  tls.DEFAULT_ECDH_CURVE = KEY_EXCHANGE;
  tls.DEFAULT_MIN_VERSION = "TLSv1.3";
  return async (input, init) => {
    try {
      return await fetch(input, init);
    } catch (error) {
      // With only `KEY_EXCHANGE` offered over TLS 1.3, the other end won't do it if the handshake fails, if it
      // refuses the version, or if it knows no TLS 1.3 and answers in TLS 1.2, which this end refuses.
      if (!/(HANDSHAKE_FAILURE|ALERT_PROTOCOL_VERSION|UNSUPPORTED_PROTOCOL)$/.test(String((error as { cause?: { code?: unknown } }).cause?.code))) throw error;
      const { origin } = new URL(input instanceof Request ? input.url : input);
      throw new RemoteError("remote-not-post-quantum", `${origin} won't do the post-quantum key exchange ${KEY_EXCHANGE}, which a token goes under. A proxy that inspects TLS refuses it too.`);
    }
  };
}

/** How long before a job's token runs out it's replaced, so that one doesn't on its way. */
const RENEW_MS = 60_000;

/** A GET over the platform's own TLS settings, whatever `postQuantumFetch` set, since GitHub's token service isn't the remote. */
const getFromGitHub = (url: URL, authorization: string) =>
  new Promise<{ readonly status: number; readonly body: string }>((resolve, reject) => {
    const request = https.get(url, { headers: { authorization }, ecdhCurve: "auto", minVersion: "TLSv1.2", signal: AbortSignal.timeout(10_000) }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (text: string) => void (body += text));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      response.on("error", reject);
    });
    request.on("error", reject);
  });

/**
 * The token GitHub gives this job, made for `audience` alone, so that a remote it's sent to can't use it at any other.
 * Kept until it's nearly run out, by how long GitHub made it last, and not by this machine's clock.
 */
export function jobToken(requestUrl: string, requestToken: string, audience: string, get = getFromGitHub, now: () => number = Date.now, wait: (ms: number) => Promise<unknown> = sleep): () => Promise<string> {
  const url = new URL(requestUrl);
  if (url.protocol !== "https:") throw new SelfieError("no-job-token", "GitHub's address for this job's token isn't https.");
  url.searchParams.set("audience", audience);
  const ask = async () => {
    for (let tries = 1; ; tries++) {
      const asked = now();
      let why: string;
      try {
        const { status, body } = await get(url, `Bearer ${requestToken}`);
        // Never says what came, which could be the token.
        const token = (jsonOf(new TextEncoder().encode(body)) as { value?: unknown } | undefined)?.value;
        const claims = typeof token === "string" ? jsonOf(Buffer.from(token.split(".")[1] ?? "", "base64url")) : undefined;
        const { iat, exp } = (claims ?? {}) as { iat?: unknown; exp?: unknown };
        if (typeof token === "string" && typeof iat === "number" && typeof exp === "number") return { token, until: asked + (exp - iat) * 1_000 - RENEW_MS };
        why = `it answered ${status}`;
      } catch (error) {
        why = (error as Error).message;
      }
      if (tries === 3) throw new SelfieError("no-job-token", `GitHub didn't give this job a token: ${why}.`);
      await wait(1_000 * tries);
    }
  };
  let held: Awaited<ReturnType<typeof ask>> | null = null;
  let asking: ReturnType<typeof ask> | null = null;
  return async () => {
    if (held !== null && held.until > now()) return held.token;
    // One asking serves every request that needs it.
    asking ??= ask().finally(() => (asking = null));
    held = await asking;
    return held.token;
  };
}

/** Who to say is asking: `SELFIE_TOKEN`, or the GitHub Actions job this runs in. */
function tokenFrom(env: NodeJS.ProcessEnv, audience: string): Pick<Remote, "token" | "cantPush"> {
  const { SELFIE_TOKEN: given, GITHUB_EVENT_NAME: event, ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: request } = env;
  if (given) return { token: async () => given, cantPush: null };
  const none = async () => null;
  if (env.GITHUB_ACTIONS !== "true") return { token: none, cantPush: null };
  if (!UPLOAD_EVENTS.some((name) => name === event)) return { token: none, cantPush: `A job that ${event} started can't push, since its code may not be the repository's own. Run it on ${UPLOAD_EVENTS.join(", ")}.` };
  if (!url || !request) return { token: none, cantPush: "This job can't ask GitHub for a token to push with. Give it `permissions:` with `id-token: write`, and with `contents: read` to check out." };
  return { token: jobToken(url, request, audience), cantPush: null };
}

/**
 * The remote that's set. Only from a flag or the environment, and never from a checkout's
 * config, which could otherwise send someone's token to any server.
 */
export function requireRemote(flag: string | undefined, env: NodeJS.ProcessEnv, fetchWith?: Fetch): Remote {
  const given = flag ?? env.SELFIE_REMOTE;
  if (given === undefined || given === "") throw new SelfieError("no-remote", "Say which server with --remote or SELFIE_REMOTE.");
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    throw new SelfieError("bad-remote", `"${given}" isn't the address of a server.`);
  }
  // The URL parser writes every IPv4 address as four numbers, so a name can't pass for one.
  const loopback = url.hostname === "localhost" || url.hostname === "[::1]" || /^127(\.\d+){3}$/.test(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new SelfieError("bad-remote", `A remote must be https, since a token goes to it, and "${given}" isn't.`);
  }
  // Every request's URL is this address with its route after it, which a query or a fragment would swallow.
  const address = url.origin + url.pathname.replace(/\/+$/, "");
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new SelfieError("bad-remote", `A remote is a server's address alone, with no user, password, query, or fragment, such as ${address}.`);
  }
  // One given is its own transport. Plain http reaches only this machine, so it has no key exchange to choose.
  const transport = fetchWith ?? (url.protocol === "https:" ? postQuantumFetch() : fetch);
  return { url: address, ...tokenFrom(env, url.origin), fetch: transport };
}

/** JSON's value, or undefined for what isn't JSON, since a proxy or a captive portal can answer anything at all. */
function jsonOf(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

/** The longest a remote may ask a request to wait before it's tried again. One asking longer fails at once, saying so. */
const LONGEST_WAIT_MS = 30_000;

/** How long an answer's `Retry-After` asks to wait, or undefined if it doesn't say in whole seconds. */
function waitAsked(response: Response): number | undefined {
  // Never a date: docs/specs/sync.rationale.md -> Retry-After.
  const header = response.headers.get("retry-after")?.trim();
  return header !== undefined && /^\d+$/.test(header) ? Number(header) * 1_000 : undefined;
}

/** A whole answer's body, read before it's taken as an answer, so one cut off partway is tried again like one that never came. */
async function ask(remote: Remote, route: string, init: RequestInit = {}): Promise<Uint8Array> {
  const headers = new Headers(init.headers);
  const url = `${remote.url}/api${route}`;
  // How long to wait before each new try of what a server may yet answer. Every step of a push or pull is safe to send again.
  const delays = remote.retryDelaysMs ?? [1_000, 4_000];
  for (let tries = 0; ; tries += 1) {
    // Undefined on the last try, which answers whatever happens.
    const delay = delays[tries];
    const token = await remote.token();
    if (token !== null) headers.set("authorization", `Bearer ${token}`);
    let response: Response;
    let bytes: Uint8Array;
    try {
      // Never followed, since a token goes only to the remote named, and fetch drops it on the way elsewhere.
      response = await remote.fetch(url, { ...init, headers, redirect: "manual" });
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      // Already said why, which another try won't change.
      if (error instanceof RemoteError) throw error;
      if (delay !== undefined) {
        await sleep(delay);
        continue;
      }
      // Node's fetch says only "fetch failed", and why in its cause.
      const { cause } = error as { cause?: { message?: string; code?: string } };
      throw new RemoteError("remote-unreachable", `Can't reach ${remote.url}: ${cause?.message || cause?.code || (error as Error).message}`);
    }
    if (response.ok) return bytes;
    const asked = waitAsked(response);
    if (delay !== undefined && (response.status >= 500 || response.status === 429) && (asked ?? 0) <= LONGEST_WAIT_MS) {
      await sleep(Math.max(delay, asked ?? 0));
      continue;
    }
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location !== null) {
      const { origin, pathname } = new URL(url);
      const to = URL.parse(location, url);
      if (to?.origin === origin) throw new RemoteError("remote-moved", `${remote.url} sends ${pathname} on to ${to.pathname}, and a request is never sent on, since it can carry a token.`);
      throw new RemoteError("remote-moved", `${remote.url} sends this on to ${to?.origin ?? location}, which a token isn't sent to. If that's the server you mean, set --remote or SELFIE_REMOTE to it.`);
    }
    const { error } = (jsonOf(bytes) ?? {}) as Partial<SyncError>;
    if (typeof error?.code !== "string" || typeof error.message !== "string") {
      const wait = asked === undefined ? "" : `, and asked to wait ${Math.ceil(asked / 1_000)} s before trying again`;
      throw new RemoteError("remote-failed", `${remote.url} answered ${response.status}${wait}.`);
    }
    throw new RemoteError(error.code, error.message, typeof error.id === "string" ? error.id : null);
  }
}

const askJson = async <T>(remote: Remote, route: string, method = "GET", body?: unknown): Promise<T> => {
  const init = body === undefined ? { method } : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const answer = jsonOf(await ask(remote, route, init));
  if (answer === undefined) throw new RemoteError("remote-failed", `${remote.url} didn't answer as a Selfie server does.`);
  return answer as T;
};

/** The project of this repository's GitHub origin, which is its numeric ID there and not its name. */
async function projectRoute(project: Project, remote: Remote): Promise<string> {
  const origin = project.repo.origin === null ? null : /^github\.com\/([^/]+)\/([^/]+)$/.exec(normalizeOrigin(project.repo.origin));
  if (origin === null) throw new RemoteError("no-github-origin", "This repository's origin isn't on GitHub, which is how a remote finds its project.");
  const { project: id } = await askJson<{ project: string }>(remote, `/repositories/${origin[1]}/${origin[2]}`);
  return `/projects/${id}`;
}

export async function allOfBatch(batches: RenderBatches, batchId: string): Promise<{ readonly batch: RenderBatch; readonly renders: readonly RecordedRender[] }> {
  const first = await batches.readBatch(batchId);
  const renders = [...first.renders];
  for (let next = first.next; next !== null; ) {
    const page = await batches.readBatch(batchId, next);
    renders.push(...page.renders);
    next = page.next;
  }
  return { batch: first.batch, renders };
}

const hashesIn = (held: readonly { readonly imageHash?: string | null | undefined }[]) => [...new Set(held.flatMap(({ imageHash }) => imageHash ?? []))];

export interface PushResult {
  readonly batchId: string;
  readonly images: { readonly sent: number; readonly alreadyThere: number };
  /** Decisions sent, or null if this token can't decide, so none could go. */
  readonly decisions: number | null;
  /** Whether this batch's built Storybook is there to open, which it can't be if it was never kept here, or the remote won't take one of its files. */
  readonly storybook: boolean;
  /** How many pairs' records went for the remote to show, since it can't decode an image to work one out. */
  readonly diffs: number;
}

/** Says which image and where, for bytes that don't decode to the image their hash names. */
async function notThatImage<T>(work: Promise<T>, message: string): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ImageDecodeError || error instanceof ImageHashMismatchError) {
      throw new SelfieError("corrupt-image", `${message}: ${error.message}`);
    }
    throw error;
  }
}

/** Which of these the remote lacks, in as many requests as that takes. */
async function askMissing(remote: Remote, route: string, hashes: readonly string[]): Promise<string[]> {
  const missing: string[] = [];
  for (const group of chunks(hashes, SYNC_LIMITS.hashes)) {
    missing.push(...(await askJson<{ missing: readonly string[] }>(remote, route, "POST", { hashes: group })).missing);
  }
  return missing;
}

/** An image from the remote, stored here, if it's the image its hash names. */
async function fetchImage(project: Project, remote: Remote, route: string, hash: string): Promise<void> {
  await notThatImage(project.store.putImage(await ask(remote, `${route}/images/${hash}`), hash), `The remote's copy of image ${hash} isn't that image`);
}

/** Fetch exactly the image a note named, even when the reference has since changed. */
export async function pullImage(project: Project, remote: Remote, hash: string): Promise<void> {
  await fetchImage(project, remote, await projectRoute(project, remote), hash);
}

/** What a server with no Git needs to know what this commit's history reaches. */
async function uploadCommits(project: Project, remote: Remote, route: string, gitSha: string): Promise<void> {
  for (const group of chunks(await commitGraph(project.repo, gitSha), SYNC_LIMITS.commits)) {
    await askJson(remote, `${route}/commits`, "POST", { commits: group });
  }
}

/**
 * Sends each pair's record the remote wants, reusing one this store keeps, and otherwise working it out,
 * fetching what it's compared with, since a server can't decode an image. Says how many went.
 */
async function uploadRecords(project: Project, remote: Remote, route: string, batchId: string): Promise<number> {
  // The pairs the remote has no record of, from every page. A remote too old to keep records has no such route, which is nothing to send.
  const needed: ImagePair[] = [];
  try {
    for (let after: string | null = ""; after !== null; ) {
      const page: NeededPairsPage = await askJson<NeededPairsPage>(remote, `${route}/batches/${batchId}/derived/needed?tag=${DIFF_TAG}&after=${after}`);
      needed.push(...page.pairs);
      // A remote older than this CLI answers with every pair at once, and no next.
      after = page.next ?? null;
    }
  } catch (error) {
    if (error instanceof RemoteError && error.code === "not-found") return 0;
    throw error;
  }
  const { store } = project;
  const pixelsOf = async (hash: string) => {
    const held = await store.getPixels(hash);
    if (held !== null) return held;
    await fetchImage(project, remote, route, hash);
    return store.getPixels(hash);
  };
  const sent = await mapConcurrently(needed, IMAGES_AT_ONCE, async (pair) => {
    const { current, golden } = pair;
    const { bytes } = await keptRecord(project.derived, pair, async () => {
      const [currentImage, goldenImage] = await Promise.all([pixelsOf(current), pixelsOf(golden)]);
      if (currentImage === null || goldenImage === null) throw new SelfieError("missing-image", `Couldn't read ${current} and ${golden} to compare them.`);
      return { current: currentImage, golden: goldenImage };
    });
    // One too large to keep there is worked out by whoever reads it.
    if (bytes.length > SYNC_LIMITS.derivedBytes) return false;
    await ask(remote, `${route}/derived/${current}/${golden}/${DIFF_TAG}`, { method: "PUT", body: bytes as Uint8Array<ArrayBuffer> });
    return true;
  });
  return sent.filter(Boolean).length;
}

/** Sends a batch, by the order in `docs/specs/sync.md` -> Pushing and pulling. */
export async function push(project: Project, remote: Remote, { batch: given, native }: { readonly batch: string | undefined; readonly native: boolean | undefined }): Promise<PushResult> {
  if (remote.cantPush !== null) throw new SelfieError("no-job-token", remote.cantPush);
  const { batches, storybooks } = project;
  const { environmentId } = await resolveRenderSettings(project.repo, { native });
  // The newest that can go, since one from a dirty tree would only be refused.
  const newest = (await batchesAtHead(project, environmentId)).batches.find(({ status, dirty }) => status !== "recording" && !dirty);
  const batchId = given ?? newest?.id;
  if (batchId === undefined) throw new SelfieError("unknown-batch", `No finished batch from a clean tree at HEAD to push. Run ${SELFIE} render first.`);
  const { batch, renders: held } = await allOfBatch(batches, batchId);
  const hashes = hashesIn(held);
  const route = await projectRoute(project, remote);
  const access = await askJson<ProjectAccess>(remote, route);

  // First, since this is what's refused for a dirty tree or an unpushed commit, and that should cost nothing.
  const { id: _, status: __, finishedAt, failedCount: ___, ...facts } = batch;
  const { status } = await askJson<{ status: string }>(remote, `${route}/batches/${batchId}`, "PUT", facts satisfies SentBatch);
  await uploadCommits(project, remote, route, batch.gitSha);

  // Its kept built Storybook, if it was kept here, sending only the files the remote lacks.
  const build = await storybooks.storybookOfBatch(batchId);
  let storybook = build !== null && (await askJson<{ kept: boolean }>(remote, `${route}/storybooks/${build}`)).kept;
  if (build !== null && !storybook) {
    const files = (await storybooks.filesOf(build)) ?? [];
    const pathOf = new Map(files.map(({ path, fileHash }) => [fileHash, path]));
    const missing = await askMissing(remote, `${route}/storybooks/files/missing`, [...pathOf.keys()]);
    try {
      await mapConcurrently(missing, IMAGES_AT_ONCE, async (fileHash) => {
        const gzipped = await storybooks.readGzippedFile(build, pathOf.get(fileHash)!);
        if (gzipped === null) throw new SelfieError("missing-image", `This store has lost a file of built Storybook ${build}.`);
        await ask(remote, `${route}/storybooks/files/${fileHash}`, { method: "PUT", headers: { "content-encoding": "gzip" }, body: gzipped as Uint8Array<ArrayBuffer> });
      });
      await askJson(remote, `${route}/storybooks/${build}`, "PUT", { files });
      storybook = true;
    } catch (error) {
      // A file larger than the remote takes means it can't keep this built Storybook, which nothing else of the batch needs.
      if (!(error instanceof RemoteError && error.code === "file-too-large")) throw error;
    }
  }
  if (storybook) await askJson(remote, `${route}/batches/${batchId}/storybook`, "POST", { build });

  // What the remote lacks of a batch it's holding, and the batch's renders.
  let sent = 0;
  if (status === "recording") {
    const missing = await askMissing(remote, `${route}/images/missing`, hashes);
    await mapConcurrently(missing, IMAGES_AT_ONCE, async (hash) => {
      // The last check an image gets, since the cloud doesn't decode what it's sent.
      const bytes = await notThatImage(project.store.getCheckedImage(hash), `This store's copy of image ${hash} isn't that image, so it can't be pushed`);
      if (bytes === null) throw new SelfieError("missing-image", `This store has lost image ${hash}, which batch ${batchId} holds.`);
      await ask(remote, `${route}/images/${hash}`, { method: "PUT", body: bytes as Uint8Array<ArrayBuffer> });
    });
    for (const group of chunks(held, SYNC_LIMITS.renders)) {
      await askJson(remote, `${route}/batches/${batchId}/renders`, "POST", { renders: group });
    }
    await askJson(remote, `${route}/batches/${batchId}/finish`, "POST", { count: held.length, finishedAt });
    sent = missing.length;
  }

  let decisions: number | null = null;
  if (access.decide) {
    // Only on what the remote now holds: this batch's images, and a story being gone.
    const images = new Set(hashes);
    const reached = await batches.decisionsForSync(batch.environment, await ancestorsOf(project.repo, batch.gitSha));
    const decided = reached.filter(({ imageHash }) => imageHash === null || images.has(imageHash));
    for (const [environment, made] of byEnvironment(decided)) {
      const decisions = made.map(({ actor: _, environment: __, ...decision }): SentDecision => decision);
      for (const group of chunks(decisions, SYNC_LIMITS.decisions)) await askJson(remote, `${route}/decisions`, "POST", { environment, decisions: group });
    }
    decisions = decided.length;
  }

  await askJson(remote, `${route}/batches/${batchId}/status`, "POST", {});
  return { batchId, images: { sent, alreadyThere: hashes.length - sent }, decisions, storybook, diffs: await uploadRecords(project, remote, route, batchId) };
}

/** The default branch's batch a pull took, for this store to tell a branch apart from. */
export interface PulledBase {
  readonly batchId: string;
  readonly gitSha: string;
  readonly images: { readonly received: number; readonly alreadyHere: number };
}

/** A batch a pull took by its ID, which is what the remote recorded, wherever it rendered. */
export interface PulledBatch {
  readonly batchId: string;
  readonly gitSha: string;
  readonly environment: string;
  readonly images: { readonly received: number; readonly alreadyHere: number };
}

export interface PullResult {
  /** The batch asked for by its ID, if one was. Its commit is what the rest is about. */
  readonly batch?: PulledBatch;
  /** Whose history was asked about, or null with no commits here. */
  readonly sha: string | null;
  readonly environment: string;
  readonly images: { readonly received: number; readonly alreadyHere: number };
  readonly decisions: number;
  /** The base of that commit, or null if the remote has none it reaches, or there's no default branch to say. */
  readonly base: PulledBase | null;
}

/**
 * Takes the decisions a commit reaches from the remote, and the images they name, so that a review here
 * reads that commit as the remote does. Merges them, so a later decision here stands. Then takes that
 * commit's base, so a branch here can be told apart from the default branch that nobody renders here.
 */
export async function pull(project: Project, remote: Remote, { commit, native }: { readonly commit: string | undefined; readonly native: boolean | undefined }): Promise<PullResult> {
  const { environmentId: environment } = await resolveRenderSettings(project.repo, { native });
  const sha = commit ?? (await headSha(project.repo));
  if (sha === null) return { sha, environment, images: { received: 0, alreadyHere: 0 }, decisions: 0, base: null };
  return pullAt(project, remote, await projectRoute(project, remote), { sha, environment });
}

/**
 * Takes one batch the remote holds, by its ID, such as one CI rendered, then pulls its commit as `pull` does, in
 * its environment, so a review of it here reads it as the remote does. Only the batch, if this clone lacks its commit.
 */
export async function pullBatch(project: Project, remote: Remote, batchId: string): Promise<PullResult> {
  const route = await projectRoute(project, remote);
  const { batch, images } = await takeBatch(project, remote, route, batchId);
  const taken = { batchId, gitSha: batch.gitSha, environment: batch.environment, images };
  if ((await resolveCommit(project.repo, batch.gitSha)) === null) {
    return { batch: taken, sha: batch.gitSha, environment: batch.environment, images: { received: 0, alreadyHere: 0 }, decisions: 0, base: null };
  }
  return { batch: taken, ...(await pullAt(project, remote, route, { sha: batch.gitSha, environment: batch.environment })) };
}

const sameKind = (a: string, b: string) => environmentKind(a) === environmentKind(b);

/** Decisions by the environment each was made in, which is what a store holds it under. */
const byEnvironment = (decisions: readonly ReachedDecision[]) => Map.groupBy(decisions, ({ environment }) => environment);

async function pullAt(project: Project, remote: Remote, route: string, { sha, environment }: { readonly sha: string; readonly environment: string }): Promise<PullResult> {
  const { batches, store, repo } = project;
  const commits = await ancestorsOf(repo, sha);
  // A page can discard everything after a story's second approval. Reduce across pages too,
  // before asking for any images, since Git's traversal order says nothing about decision time.
  let decisions: readonly ReachedDecision[] = [];
  for (const page of chunks(commits, SYNC_LIMITS.shas)) {
    const answer = await askJson<ReachedAnswer>(remote, `${route}/decisions/reached`, "POST", { environment, commits: page });
    // A remote older than this CLI answers only from the environment asked about, and doesn't say so.
    const reached = answer.decisions.map((decision): ReachedDecision => ({ ...decision, environment: decision.environment ?? environment }));
    if (!reached.every((decision) => sameKind(decision.environment, environment))) {
      throw new RemoteError("remote-failed", `${remote.url} answered with decisions from an environment that can't be compared with the one asked about.`);
    }
    decisions = decisionsThatCount([...decisions, ...reached]);
  }
  const hashes = hashesIn(decisions);
  const missing = await store.missingImages(hashes);
  await mapConcurrently(missing, IMAGES_AT_ONCE, (hash) => fetchImage(project, remote, route, hash));
  for (const [made, group] of byEnvironment(decisions)) await batches.mergeDecisions(made, group);
  const base = await pullBase(project, remote, route, { environment, sha, commits });
  return { sha, environment, images: { received: missing.length, alreadyHere: hashes.length - missing.length }, decisions: decisions.length, base };
}

/**
 * The newest batch of the default branch that a commit reaches, other than at itself, as `approvedSinceOf` would
 * find it here, recorded under its own ID as the remote received it. Nothing is fetched if it's already here.
 */
async function pullBase(project: Project, remote: Remote, route: string, { environment, sha, commits }: { readonly environment: string; readonly sha: string; readonly commits: readonly string[] }): Promise<PulledBase | null> {
  const { defaultBranch } = await defaultBranchOf(project.repo, sha);
  if (defaultBranch === null) return null;
  let newest: RenderBatch | null = null;
  for (const page of chunks(commits, SYNC_LIMITS.shas)) {
    const { batch }: BaseAnswer = await askJson<BaseAnswer>(remote, `${route}/batches/base`, "POST", { environment, branch: defaultBranch, gitSha: sha, anyOfKind: true, commits: page } satisfies BaseRequest);
    if (batch === null) continue;
    const { id, gitSha, finishedAt } = batch;
    if (!isBatchId(id) || finishedAt === null || batch.dirty || batch.storyFilter !== null || batch.branch !== defaultBranch || !sameKind(batch.environment, environment) || gitSha === sha || !page.includes(gitSha)) {
      throw new RemoteError("remote-failed", `${remote.url} answered with a batch that isn't the base asked for.`);
    }
    // Same order as newestOfBranchWhere, including a tie at the page boundary.
    if (newest === null || batch.startedAt > newest.startedAt || (batch.startedAt === newest.startedAt && id > newest.id)) newest = batch;
  }
  if (newest === null) return null;
  return { batchId: newest.id, gitSha: newest.gitSha, images: (await takeBatch(project, remote, route, newest.id)).images };
}

/** A finished batch the remote holds, recorded here under its own ID as the remote received it. Nothing is fetched if it's already here. */
async function takeBatch(project: Project, remote: Remote, route: string, id: string): Promise<{ readonly batch: RenderBatch; readonly images: PulledBatch["images"] }> {
  const { batches, store } = project;
  const here = await batches.getBatch(id);
  if (here !== null && here.status !== "recording") {
    return { batch: here, images: { received: 0, alreadyHere: hashesIn((await allOfBatch(batches, id)).renders).length } };
  }
  const renders: RecordedRender[] = [];
  let batch: RenderBatch | null = null;
  for (let after: string | null = ""; after !== null; ) {
    const page: RendersPage = await askJson<RendersPage>(remote, `${route}/batches/${id}/renders?after=${after}`);
    // A remote older than this CLI sends no batch with its renders.
    batch = page.batch ?? null;
    renders.push(...page.renders);
    after = page.next;
  }
  if (batch === null) throw new RemoteError("remote-failed", `${remote.url} didn't say what batch ${id} is, so it's older than this CLI, which can't take a batch from it.`);
  if (batch.id !== id || batch.finishedAt === null) throw new RemoteError("remote-failed", `${remote.url} answered with a batch that isn't the one asked for.`);
  // Images first, so one that isn't what its hash names leaves no batch here.
  const hashes = hashesIn(renders);
  const missing = await store.missingImages(hashes);
  await mapConcurrently(missing, IMAGES_AT_ONCE, (hash) => fetchImage(project, remote, route, hash));
  const { id: _, status: __, finishedAt, failedCount: ___, ...facts } = batch;
  await batches.receiveBatch({ id, ...facts });
  await batches.recordRenders(id, renders);
  await batches.finishBatch(id, renders.length, finishedAt);
  return { batch, images: { received: missing.length, alreadyHere: hashes.length - missing.length } };
}
