// The routes other stores sync through, over `RenderBatches` and `Store` and whatever the platform says
// about access. See `docs/specs/sync.md`, which owns what they do and why. Nothing here knows GitHub,
// so they run on any platform, and are tested with a stand-in for it.
import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { assertViewport, ImageDecodeError, InputError, isDerivedTag, isGitSha, isImageHash, isBatchId, BatchError, type PlacedDecision, type ReceivedBatch, type BuiltStorybooks, type DerivedBlobs, type ReceivingStore, type RecordedRender, type RenderBatches, type StoryFilter, type Viewport } from "selfie-store";
import { SYNC_LIMITS, type BaseAnswer, type NeededPairsPage, type ProjectAccess, type ReachedAnswer, type RendersPage } from "../shared/sync-api.ts";
import { afterResponse, boundedBody, boundedJson, failure, imageResponse, INTERNAL_ERROR, noStoreByDefault } from "./http.ts";
import { sha256OfGzipped, TooLargeError } from "./gzipped-hash.ts";

/** What a token may do in a project. */
export interface SyncAccess {
  readonly view: boolean;
  readonly upload: boolean;
  /** Who a decision from this token is by, or null if it can't decide. */
  readonly decider: string | null;
}

/** What a project may still upload. Each says why not in words for whoever pushed, or null if it may. */
export interface UploadLimits {
  /** The largest file it takes, as it's sent. */
  readonly fileBytes: number;
  /** Why it takes no new batch. */
  whyPaused(): Promise<string | null>;
  /** Why it takes nothing more at all, not even the rest of a batch it has begun. */
  whyFull(): Promise<string | null>;
  /** Told that a commit's batch was refused, so it can say so where people look. */
  refused(gitSha: string, environment: string, why: string): Promise<void>;
  /** Counts a file the store keeps no row of. */
  addFile(bytes: number): Promise<void>;
}

/** One project, as this token sees it. */
export interface SyncProject {
  readonly access: SyncAccess;
  /** What a batch's base is on (`docs/specs/renders.md` -> Approved since a base). */
  readonly defaultBranch: string;
  readonly batches: RenderBatches;
  readonly store: ReceivingStore;
  readonly storybooks: BuiltStorybooks;
  readonly derived: DerivedBlobs;
  /** Left out for one with no limits. */
  readonly limits?: UploadLimits | undefined;
  /** Whether the project's repository has this commit where anyone may see it. */
  hasCommit(gitSha: string): Promise<boolean>;
  /** Told when what a commit's batch reads as may have changed, so it can say so where people look. */
  commitChanged?(gitSha: string, environment: string): Promise<void>;
  /** Commits whose decisions changed in one merge, including decisions on earlier batches. */
  decisionsChanged?(commits: readonly string[], environment: string): Promise<void>;
}

/** What the routes are given by a platform. */
export interface SyncHost {
  /** A project this token can do something in, or null, whether or not it exists. */
  open(project: string, token: string | null): Promise<SyncProject | null>;
  /** The project of this repository, or null if this token can't know, whether or not it exists. */
  findProject(owner: string, name: string, token: string | null): Promise<string | null>;
  /** The largest image file to read, since a request holds a whole one in memory. */
  readonly maxImageBytes?: number;
  readonly now?: () => number;
}

/** What a 413 says is too large, by its code. */
const NOUNS = { image: "images", file: "files", derived: "derived blobs", body: "request bodies" } as const;

class Refusal extends Error {
  readonly code: string;
  readonly status: ContentfulStatusCode;

  constructor(status: ContentfulStatusCode, code: string, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const badRequest = (message: string) => new Refusal(400, "bad-request", message);
/** The same whether it doesn't exist or can't be seen, so nobody learns which. */
const notFound = () => new Refusal(404, "not-found", "This project doesn't exist, or you can't see it.");

const asRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw badRequest("Expected a JSON object.");
  return value as Record<string, unknown>;
};

function listOf(value: unknown, most: number, what: string): readonly unknown[] {
  if (!Array.isArray(value) || value.length > most) throw badRequest(`${what} must be a list of at most ${most}.`);
  return value;
}

const readText = (value: unknown, what: string): string => {
  if (typeof value !== "string" || value === "") throw badRequest(`${what} must be text.`);
  return value;
};

const orNull = <T>(value: unknown, read: (present: unknown) => T): T | null => (value === null || value === undefined ? null : read(value));

function readSha(value: unknown, what: string): string {
  if (typeof value !== "string" || !isGitSha(value)) throw badRequest(`${what} must be a full Git SHA.`);
  return value;
}

function readBatchId(value: unknown): string {
  if (typeof value !== "string" || !isBatchId(value)) throw badRequest("That isn't a batch ID.");
  return value;
}

const readWhole = (value: unknown, what: string): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw badRequest(`${what} must be a whole number.`);
  return value as number;
};

function readHash(value: unknown): string {
  if (typeof value !== "string" || !isImageHash(value)) throw badRequest("That isn't an image hash.");
  return value;
}

function readTag(value: unknown): string {
  if (typeof value !== "string" || !isDerivedTag(value)) throw badRequest("tag must name a kind of derived blob, such as diff-1.");
  return value;
}

const readTexts = (value: unknown, what: string): readonly string[] => {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw badRequest(`${what} must be a list of text.`);
  return value;
};

function readViewport(value: unknown): Viewport {
  const { width, height } = asRecord(value);
  const viewport = { width: width as number, height: height as number };
  assertViewport(viewport);
  return viewport;
}

/** The routes, to mount under `/api`. */
export function createSyncApi(host: SyncHost): Hono {
  const api = new Hono();
  const now = host.now ?? Date.now;
  const maxImageBytes = host.maxImageBytes ?? 64 * 1024 * 1024;

  // As HTTP has it: the scheme's name in any case, then one or more spaces.
  const tokenOf = (context: Context) => context.req.header("authorization")?.match(/^Bearer +(.+)$/i)?.[1] ?? null;

  /**
   * A route of a project, which reads nothing of the request before the token may do what it needs there.
   * Nobody learns the project exists unless the token can do something in it.
   */
  const needing =
    (need: "any" | "view" | "upload" | "decide", route: (context: Context, project: SyncProject) => Promise<Response>) =>
    async (context: Context): Promise<Response> => {
      const project = await host.open(context.req.param("project") ?? "", tokenOf(context));
      if (project === null) throw notFound();
      const { view, upload, decider } = project.access;
      const may = { any: view || upload || decider !== null, view, upload, decide: decider !== null };
      if (!may.any) throw notFound();
      if (!may[need]) throw new Refusal(403, "not-allowed", "You can't do this in this project.");
      return route(context, project);
    };

  const uploadsPaused = (why: string) => new Refusal(403, "uploads-paused", `${why}.`);
  /** A route that stores what it's sent, which a project that's full takes none of, unread. */
  const storing = (route: (context: Context, project: SyncProject) => Promise<Response>) =>
    needing("upload", async (context, project) => {
      const why = (await project.limits?.whyFull()) ?? null;
      if (why !== null) throw uploadsPaused(why);
      return route(context, project);
    });

  const tooLarge = (kind: keyof typeof NOUNS, most: number, as = "") => new Refusal(413, `${kind}-too-large`, `This server takes ${NOUNS[kind]} of at most ${most} bytes${as}.`);
  const readLimited = (context: Context, kind: keyof typeof NOUNS = "file", most = maxImageBytes) => boundedBody(context, most, () => tooLarge(kind, most));
  const bodyOf = async (context: Context, most: number) => asRecord(await boundedJson(context, most, () => tooLarge("body", most)));

  api.onError((error, context) => {
    if (error instanceof Refusal) return context.json(failure(error.code, error.message), error.status);
    if (error instanceof BatchError) return context.json(failure(error.code, error.message), error.code === "unknown-batch" || error.code === "unknown-image" ? 404 : 409);
    // Never any other `RangeError` or `TypeError`, which would be this server's own mistake, saying what it was working on.
    if (error instanceof InputError) return context.json(failure("bad-request", error.message), 400);
    // `errorCodes` logs it, under the code the person sees.
    return context.json(INTERNAL_ERROR, 500);
  });

  api.use(noStoreByDefault);

  api.get("/repositories/:owner/:name", async (context) => {
    const { owner, name } = context.req.param();
    const project = await host.findProject(owner, name, tokenOf(context));
    if (project === null) throw notFound();
    return context.json({ project });
  });

  api.get("/projects/:project", needing("any", async (context, { access: { view, upload, decider } }) => context.json({ view, upload, decide: decider !== null } satisfies ProjectAccess)));

  api.post("/projects/:project/images/missing", needing("upload", async (context, { store }) => {
    const hashes = listOf((await bodyOf(context, SYNC_LIMITS.hashesBytes)).hashes, SYNC_LIMITS.hashes, "hashes").map(readHash);
    return context.json({ missing: await store.missingImages(hashes) });
  }));

  api.put("/projects/:project/images/:hash", storing(async (context, { store, limits }) => {
    const hash = readHash(context.req.param("hash"));
    const bytes = await readLimited(context, "image", Math.min(maxImageBytes, limits?.fileBytes ?? Infinity));
    try {
      await store.receiveImage(bytes, hash);
    } catch (error) {
      if (error instanceof ImageDecodeError) throw new Refusal(400, "bad-image", error.message);
      throw error;
    }
    return context.json({ hash });
  }));

  api.get("/projects/:project/images/:hash", needing("view", async (context, { store }) => {
    const bytes = await store.getImage(readHash(context.req.param("hash")));
    if (bytes === null) throw new Refusal(404, "unknown-image", "This project doesn't hold that image.");
    return imageResponse(context, bytes);
  }));

  api.put("/projects/:project/batches/:id", needing("upload", async (context, project) => {
    const { batches } = project;
    const id = readBatchId(context.req.param("id"));
    const { gitSha, environment, startedAt, dirty, storyFilter, reusedFromBatch, scale, viewport, branch } = await bodyOf(context, SYNC_LIMITS.jsonBytes);
    if (typeof dirty !== "boolean") throw badRequest("dirty must be true or false.");
    if (typeof scale !== "number") throw badRequest("scale must be a number.");
    // A batch's facts as its sender states them, whose times can't be later than now.
    const received: ReceivedBatch = {
      id,
      gitSha: readSha(gitSha, "gitSha"),
      environment: readText(environment, "environment"),
      startedAt: Math.min(readWhole(startedAt, "startedAt"), now()),
      dirty,
      // Checked here, since a batch keeps it for good, and every page and status that reads the batch reads it.
      storyFilter: orNull(storyFilter, (filter): StoryFilter => {
        const { patterns, unmatched } = asRecord(filter);
        return { patterns: readTexts(patterns, "storyFilter.patterns"), unmatched: readTexts(unmatched, "storyFilter.unmatched") };
      }),
      reusedFromBatch: orNull(reusedFromBatch, readBatchId),
      scale,
      viewport: readViewport(viewport),
      branch: orNull(branch, (name) => readText(name, "branch")),
    };
    if (dirty) throw new Refusal(409, "batch-dirty", "This batch is from a dirty tree, so it may show work that's in no commit.");
    const existing = await batches.getBatch(id);
    if (existing?.gitSha !== received.gitSha && !(await project.hasCommit(received.gitSha))) {
      throw new Refusal(409, "commit-not-pushed", `The repository doesn't have ${received.gitSha}. Push your commit, then this batch.`);
    }
    // Before anything of it is here, and never once it's begun, so a batch isn't left half recorded.
    const why = existing === null ? ((await project.limits?.whyPaused()) ?? null) : null;
    if (why !== null) {
      await afterResponse(context, project.limits!.refused(received.gitSha, received.environment, why));
      throw uploadsPaused(why);
    }
    // A resend keeps the time it was first given, which its clock may since have passed.
    const { status } = await batches.receiveBatch(existing === null ? received : { ...received, startedAt: existing.startedAt });
    return context.json({ status });
  }));

  api.post("/projects/:project/batches/:id/renders", storing(async (context, { batches }) => {
    const items = listOf((await bodyOf(context, SYNC_LIMITS.jsonBytes)).renders, SYNC_LIMITS.renders, "renders").map((value): RecordedRender => {
      const { story, imageHash, failure, viewport } = asRecord(value);
      const named = { story: readText(story, "story"), viewport: orNull(viewport, readViewport) ?? undefined };
      if (imageHash === null || imageHash === undefined) return { ...named, failure: readText(failure, "failure") };
      return { ...named, imageHash: readHash(imageHash), failure: orNull(failure, (present) => readText(present, "failure")) ?? undefined };
    });
    await batches.recordRenders(readBatchId(context.req.param("id")), items);
    return context.json({ recorded: items.length });
  }));

  api.post("/projects/:project/batches/:id/finish", needing("upload", async (context, { batches }) => {
    const { count, finishedAt } = await bodyOf(context, SYNC_LIMITS.hashesBytes);
    const { status } = await batches.finishBatch(readBatchId(context.req.param("id")), readWhole(count, "count"), Math.min(readWhole(finishedAt, "finishedAt"), now()));
    return context.json({ status });
  }));

  // The last word of a push, once its decisions are there too.
  api.post("/projects/:project/batches/:id/status", needing("upload", async (context, project) => {
    const id = readBatchId(context.req.param("id"));
    const batch = await project.batches.getBatch(id);
    if (batch === null) throw new Refusal(404, "unknown-batch", `No batch ${id} in this project.`);
    if (project.commitChanged !== undefined) await afterResponse(context, project.commitChanged(batch.gitSha, batch.environment));
    return context.json({ asked: true });
  }));

  api.post("/projects/:project/decisions", needing("decide", async (context, project) => {
    const { batches, access } = project;
    const { environment, decisions } = await bodyOf(context, SYNC_LIMITS.jsonBytes);
    const at = now();
    const received = listOf(decisions, SYNC_LIMITS.decisions, "decisions").map((value): PlacedDecision => {
      const { story, imageHash, decision, at: decidedAt, gitSha, batchId } = asRecord(value);
      if (decision !== "approved" && decision !== "undone") throw badRequest('decision must be "approved" or "undone".');
      return { story: readText(story, "story"), imageHash: imageHash === null ? null : readHash(imageHash), decision, actor: access.decider!, at: Math.min(readWhole(decidedAt, "at"), at), gitSha: readSha(gitSha, "gitSha"), batchId: readBatchId(batchId) };
    });
    const name = readText(environment, "environment");
    const changed = project.decisionsChanged === undefined ? [] : await batches.commitsChangedBy(name, received);
    await batches.mergeDecisions(name, received);
    if (changed.length > 0 && project.decisionsChanged !== undefined) await afterResponse(context, project.decisionsChanged(changed, name));
    return context.json({ merged: received.length });
  }));

  api.post("/projects/:project/commits", storing(async (context, { batches }) => {
    const commits = listOf((await bodyOf(context, SYNC_LIMITS.jsonBytes)).commits, SYNC_LIMITS.commits, "commits").map((value) => {
      const { sha, parents } = asRecord(value);
      return { sha: readSha(sha, "sha"), parents: listOf(parents, 64, "parents").map((parent) => readSha(parent, "A parent")) };
    });
    await batches.recordCommits(commits);
    return context.json({ recorded: commits.length });
  }));

  api.post("/projects/:project/storybooks/files/missing", needing("upload", async (context, { storybooks }) => {
    const hashes = listOf((await bodyOf(context, SYNC_LIMITS.hashesBytes)).hashes, SYNC_LIMITS.hashes, "hashes").map(readHash);
    return context.json({ missing: await storybooks.missingFiles(hashes) });
  }));

  api.put("/projects/:project/storybooks/files/:hash", storing(async (context, { storybooks, limits }) => {
    const hash = readHash(context.req.param("hash"));
    if (context.req.header("content-encoding")?.trim().toLowerCase() !== "gzip") throw badRequest("A built Storybook's file is sent gzipped, with Content-Encoding: gzip.");
    const gzipped = await readLimited(context, "file", Math.min(maxImageBytes, limits?.fileBytes ?? Infinity));
    // Sent again, it's already checked, so there's nothing to decompress.
    if ((await storybooks.missingFiles([hash])).length === 0) return context.json({ hash });
    // Whatever a built Storybook is, a file's name is its bytes' hash, so one file can't stand in for another.
    const kept = await storybooks.putGzippedFile(gzipped, (sent) => sha256OfGzipped(sent, maxImageBytes)).catch((error: unknown) => {
      throw error instanceof TooLargeError ? tooLarge("file", maxImageBytes, ", decompressed") : error;
    });
    if (kept !== hash) throw badRequest(`Those bytes hash to ${kept}, not ${hash}.`);
    return context.json({ hash });
  }));

  api.get("/projects/:project/storybooks/:build", needing("upload", async (context, { storybooks }) => context.json({ kept: await storybooks.has(readHash(context.req.param("build"))) })));

  api.put("/projects/:project/storybooks/:build", storing(async (context, { storybooks, limits }) => {
    const build = readHash(context.req.param("build"));
    // The list is kept as a file, so it's held to a project's limit on one.
    const most = Math.min(SYNC_LIMITS.jsonBytes, limits?.fileBytes ?? Infinity);
    const list = asRecord(await boundedJson(context, most, () => tooLarge(limits === undefined ? "body" : "file", most)));
    const files = listOf(list.files, 100_000, "files").map((value) => {
      const { path, fileHash } = asRecord(value);
      return { path: readText(path, "path"), fileHash: readHash(fileHash) };
    });
    // A row says every file is here, so it's only written once that's so.
    const missing = await storybooks.missingFiles(files.map(({ fileHash }) => fileHash));
    if (missing.length > 0) throw new Refusal(409, "missing-files", `${missing.length} of this built Storybook's files aren't here yet.`);
    await storybooks.putStorybook(build, files);
    return context.json({ build });
  }));

  api.post("/projects/:project/batches/:id/storybook", needing("upload", async (context, { storybooks }) => {
    const build = readHash((await bodyOf(context, SYNC_LIMITS.hashesBytes)).build);
    await storybooks.recordBatchStorybook(readBatchId(context.req.param("id")), build);
    return context.json({ build });
  }));

  // A page of the changed pairs a batch's pages show, which this server can't compare for itself, that it holds nothing of under this tag.
  api.get("/projects/:project/batches/:id/derived/needed", needing("upload", async (context, { batches, derived, defaultBranch }) => {
    const tag = readTag(context.req.query("tag"));
    const after = context.req.query("after") ?? "";
    // Where the last page ended: its last pair, by both hashes.
    if (after !== "" && !/^[0-9a-f]{64}\/[0-9a-f]{64}$/.test(after)) throw badRequest("after must be where the last page ended.");
    const batchId = readBatchId(context.req.param("id"));
    const { base, current, renders } = await batches.approvedSinceReached(batchId, defaultBranch);
    // And each against its base's image, which is what a page shows of what the branch changed.
    const sinceBase = base === null ? [] : (await batches.compareWithBatch(batchId, base.id)).renders;
    const changed = new Map(
      [...current.renders, ...renders, ...sinceBase].flatMap(({ state, imageHash, goldenHash }) =>
        state === "changed" && imageHash !== null && goldenHash !== null ? [[`${imageHash}/${goldenHash}`, { current: imageHash, golden: goldenHash }] as const] : [],
      ),
    );
    // In the order of their hashes, so a page starts where the last ended, whatever was decided between them.
    const left = [...changed.keys()].filter((key) => key > after).sort();
    // Each is a request to blob storage, and one invocation of a Worker may make as few as 1,000 of those and its SQL together.
    const page = left.slice(0, 500).map((key) => changed.get(key)!);
    const isHeld = await derived.hasEach(page, tag);
    return context.json({ pairs: page.filter((_, i) => !isHeld[i]), next: left.length > page.length ? left[page.length - 1]! : null } satisfies NeededPairsPage);
  }));

  // Kept as it's sent, and never read here: whoever reads it checks it, and works it out again if it can't use it.
  api.put("/projects/:project/derived/:current/:golden/:tag", storing(async (context, { derived, limits }) => {
    const { current, golden, tag } = context.req.param();
    const pair = { current: readHash(current), golden: readHash(golden) };
    const bytes = await readLimited(context, "derived", SYNC_LIMITS.derivedBytes);
    // First, so none is ever kept uncounted.
    if (limits !== undefined && !(await derived.has(pair, readTag(tag)))) await limits.addFile(bytes.length);
    await derived.put(pair, readTag(tag), bytes);
    return context.json({ stored: true });
  }));

  // What a local store needs to read a commit as this one does. Not by the graph, since that commit may not have been pushed yet.
  api.post("/projects/:project/decisions/reached", needing("view", async (context, { batches }) => {
    const { environment, commits } = await bodyOf(context, SYNC_LIMITS.hashesBytes);
    const shas = listOf(commits, SYNC_LIMITS.shas, "commits").map((sha) => readSha(sha, "A commit"));
    return context.json({ decisions: await batches.decisionsForSync(readText(environment, "environment"), shas) } satisfies ReachedAnswer);
  }));

  // A commit's base, for a store that doesn't render the default branch. By the commits it's sent, as `decisions/reached` is.
  api.post("/projects/:project/batches/base", needing("view", async (context, { batches }) => {
    const { environment, branch, gitSha, anyOfKind, commits } = await bodyOf(context, SYNC_LIMITS.hashesBytes);
    const shas = listOf(commits, SYNC_LIMITS.shas, "commits").map((sha) => readSha(sha, "A commit"));
    const batch = await batches.baseAmong(readText(branch, "branch"), { environment: readText(environment, "environment"), gitSha: readSha(gitSha, "gitSha") }, shas, { exactly: anyOfKind !== true });
    return context.json({ batch } satisfies BaseAnswer);
  }));

  // A page of what a finished batch holds, for another store to take, as a push sends it.
  api.get("/projects/:project/batches/:id/renders", needing("view", async (context, { batches }) => {
    const after = context.req.query("after") ?? "";
    if (!/^\d{0,19}$/.test(after)) throw badRequest("after must be where the last page ended.");
    return context.json((await batches.readBatch(readBatchId(context.req.param("id")), after, SYNC_LIMITS.renders)) satisfies RendersPage);
  }));

  api.all("*", (context) => context.json(failure("not-found", "No such route."), 404));

  return api;
}
