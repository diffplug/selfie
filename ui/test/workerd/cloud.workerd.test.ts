// The whole cloud service inside workerd, on its local D1 and R2, with stand-ins for GitHub and for
// pgstencil's auth adapter. Nothing crosses to Node, and no account is involved. These run in order, each on what the last left.
import { gzip, sha256, toHex } from "selfie-store";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ExecutionContext } from "hono";
import { D1BindingAdapter } from "selfie-store/adapters/d1-binding";
import type { R2BucketLike } from "selfie-store/adapters/r2";
import { createCloudApp } from "../../src/worker/app.ts";
import { eraseDue } from "../../src/worker/deletions.ts";
import type { HostedListing } from "../../src/worker/projects.ts";
import { registry, type LastCopies } from "../../src/worker/registry.ts";
import type { RewindableObject } from "../../src/worker/rewind.ts";
import type { Addable, PersonAccess, PostedStatus, Repository } from "../../src/worker/github.ts";
import { pgstencilLogin, type AuthFetch } from "../../src/worker/login.ts";
import { storybookOriginOf } from "../../src/worker/storybook-origins.ts";
import type { BatchContext, OpenPullRequest, ReviewsView } from "../../src/shared/api.ts";

const ORIGIN = "https://review.test";
const STORYBOOKS = "https://storybooks.test";
/** Where a kept built Storybook is, at the origin that's its own. */
const storybookAt = async (project: string, build: string) => `${await storybookOriginOf(STORYBOOKS, project, build)}/${project}/built-storybooks/${build}/`;
const WRITER_TOKEN = "the-writer-token";
const REFUSAL_MS = 15;
const OPERATOR_TOKEN = "the-operator-token";
const FORMER = "https://hackathon.test";
const UPLOAD = "the-upload-token";
const OTHER_UPLOAD = "another-projects-upload-token";
const ENV = "container-linux-arm64-0123456789abcdef";
const FIRST_SHA = "a".repeat(40);
const NEXT_SHA = "b".repeat(40);
const UNPUSHED = "c".repeat(40);
const FIRST = "11111111-1111-4111-8111-111111111111";
const NEXT = "22222222-2222-4222-8222-222222222222";
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const png = fromBase64("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4XmM4IScHRwzEcQCxYxBBF7FZ1QAAAABJRU5ErkJggg==");
const hash = "6fc35503986a1b85896ca807408798a0bbbf1ad557fd91ee6d19f5ba0469e636";

const statuses: { sha: string; status: PostedStatus; url: string }[] = [];
/** Makes the next status wait before it reaches GitHub, as a slow answer does, and says when it's waiting. */
let holdStatus: { readonly waiting: () => void; readonly until: Promise<void> } | null = null;
/** What GitHub says is open, or why it won't say, or an answer that never comes. */
let openPulls: readonly OpenPullRequest[] | Error | Promise<never> = [];
let pullsAsked = 0;
/** Whether the built client's files are missing, as from a deploy without its build. */
let clientMissing = false;
/** Which repositories GitHub says are private, or that it won't say, or an answer that never comes. */
let privateIds: readonly string[] | Error = [];
let visibilityAsked = 0;
/** Makes GitHub's next answer to that come late. */
let holdVisibility: Promise<void> | null = null;
/** Runs while GitHub is being asked for that. */
let whileAsked: () => void = () => undefined;
/** Runs while the auth adapter is being asked whose session it is. */
let whileLookedUp: () => void = () => undefined;
/** What GitHub lets each account do, whatever the project, or that it won't say. Whoever isn't here may do nothing. */
const people: Record<string, PersonAccess | Error> = {
  "2924992": { login: "nedtwigg", view: true, decide: true, admin: true },
  "1": { login: "stranger", view: false, decide: false, admin: false },
  "2": { login: "reader", view: true, decide: false, admin: false },
};
let peopleAsked = 0;
/** Makes GitHub take this long to say what someone may do. */
let personTakes = 0;
/** What Postgres says is registered, or that it won't say. */
let rows: readonly HostedListing[] | Error = [];
let registryAsked = 0;
/** Who has asked to join, and whom the operator has invited, by account. */
const standings: Record<string, "invited" | "asked"> = { "2924992": "invited" };
/** Whose accounts were deleted, or that Postgres won't. */
const forgotten: string[] = [];
let forgetting: Error | null = null;
/** Which projects someone has asked to delete, by who asked. */
const deleted = new Map<string, string>();
let deletionIsLate: boolean | Error = false;
/** What the App is installed on, by who administers it, or that GitHub won't say. */
let installed: readonly (Addable & { readonly admin: string; readonly installation: string })[] | Error = [];
let addableAsked = 0;
/** What GitHub says each repository is called now, by its ID, or that it won't say. The App is installed on no other. */
let called: Readonly<Record<string, Repository>> | Error = {};
let namesAsked = 0;
/** What Postgres says of the latest night's copies, or that it won't say. */
let copies: LastCopies | null | Error = null;
/** The service's clock, which only the pull requests' test moves. */
let clock = 1_000_000;
/** Runs with these rows registered, a minute later, and then none. */
const withRows = async (listed: typeof rows, work: () => Promise<void>) => {
  rows = listed;
  clock += 60_000;
  try {
    await work();
  } finally {
    rows = [];
    clock += 60_000;
  }
};
let app: ReturnType<typeof createCloudApp>;
let cookie = "";

/**
 * pgstencil's adapter, as far as the Worker uses it: a CSRF token, GitHub's authorization URL, a session from
 * GitHub's callback (whose `code` here says whose account it is), the session's accounts, and signing out.
 * It can't list a `broken` session's accounts, and can't sign a `stuck` one out.
 */
const signedOut: string[] = [];
/** How many times anything has asked for a session's accounts, which is how the Worker learns who's asking. */
let accountLookups = 0;
const fakeAuth: AuthFetch = async (request) => {
  const url = new URL(request.url);
  const cookies = request.headers.get("cookie") ?? "";
  const session = /__Host-pgstencil\.session_token=([^;]+)/.exec(cookies)?.[1];
  const json = (body: unknown, setCookie?: string) => {
    const response = Response.json(body);
    if (setCookie !== undefined) response.headers.append("set-cookie", setCookie);
    return response;
  };
  const csrfOk = () => request.headers.get("origin") === ORIGIN && request.headers.get("x-csrf-token") === "t" && cookies.includes("__Host-pgstencil.csrf=t.sig");
  switch (`${request.method} ${url.pathname}`) {
    case "GET /api/auth/csrf":
      return json({ csrf: "t" }, "__Host-pgstencil.csrf=t.sig; Path=/; HttpOnly; SameSite=Lax; Secure");
    case "POST /api/auth/sign-in/social":
      if (!csrfOk()) return new Response(null, { status: 403 });
      return json({ url: "https://github.com/login/oauth/authorize?state=s", redirect: false }, "__Host-pgstencil.state=s; Path=/; HttpOnly; SameSite=Lax; Secure");
    case "GET /api/auth/callback/github": {
      if (url.searchParams.get("code") === "refused") return new Response(null, { status: 302, headers: { location: `${ORIGIN}/sign-in?failed=1&error=state_mismatch` } });
      if (url.searchParams.get("code") === "crash") return new Response("GitHub identity request failed", { status: 500 });
      const response = new Response(null, { status: 302, headers: { location: `${ORIGIN}/signed-in` } });
      response.headers.append("set-cookie", `__Host-pgstencil.session_token=${url.searchParams.get("code")}; Path=/; HttpOnly; SameSite=Lax; Secure`);
      return response;
    }
    case "GET /api/auth/list-accounts":
      accountLookups++;
      whileLookedUp();
      if (session === "stalled") return new Promise<never>(() => undefined);
      if (session === "reader") return json([{ providerId: "github", accountId: "2" }]);
      if (session === "writer") return json([{ providerId: "github", accountId: "2924992" }]);
      if (session === "stranger" || session === "stuck") return json([{ providerId: "github", accountId: "1" }]);
      if (session === "broken") return new Response(null, { status: 500 });
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    case "POST /api/auth/sign-out":
      if (!csrfOk()) return new Response(null, { status: 403 });
      if (session === "stuck") return Response.json({ message: "Authentication failed; please try again" }, { status: 500 });
      signedOut.push(session ?? "");
      return json({ success: true }, "__Host-pgstencil.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure");
    default:
      return new Response(null, { status: 404 });
  }
};

const projectApi = (project: string) => (method: string, route: string, token: string | null, body?: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
  app.request(`${ORIGIN}/api/projects/${project}${route}`, {
    method,
    headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...headers },
    ...(body === undefined ? {} : { body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
  });
const api = projectApi("42");

/** As the review page asks: signed in, with a session the auth adapter can't answer for, or neither. */
const review = (method: string, route: string, { body, signedIn = false, session, executionContext }: { body?: unknown; signedIn?: boolean; session?: string; executionContext?: ExecutionContext } = {}) =>
  app.request(
    `${ORIGIN}/diffplug/selfie/api${route}`,
    {
      method,
      headers: { origin: ORIGIN, "content-type": "application/json", "x-selfie-request": "review-ui", ...(signedIn ? { cookie } : session === undefined ? {} : { cookie: session }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    {},
    executionContext,
  );

const facts = (gitSha: string, branch = "main") => ({ gitSha, environment: ENV, startedAt: 500, dirty: false, storyFilter: null, reusedFromBatch: null, scale: 1, viewport: { width: 1200, height: 900 }, branch });

/** A push from CI: a batch of these stories' images on a branch, the writer's decisions synced, and then its status. */
async function pushBatch(id: string, sha: string, { images = { a: hash } as Record<string, string>, branch = "main", approve = [] as string[], storyFilter = null as { patterns: string[]; unmatched: string[] } | null, environment = ENV } = {}) {
  const renders = Object.entries(images).map(([story, imageHash]) => ({ story, imageHash }));
  expect((await api("PUT", `/batches/${id}`, UPLOAD, { ...facts(sha, branch), storyFilter, environment })).status).toBe(200);
  expect((await api("POST", `/batches/${id}/renders`, UPLOAD, { renders })).status).toBe(200);
  expect((await api("POST", `/batches/${id}/finish`, UPLOAD, { count: renders.length, finishedAt: 600 })).status).toBe(200);
  const decisions = approve.map((story) => ({ story, imageHash: images[story], decision: "approved", at: 900, gitSha: sha, batchId: id }));
  if (decisions.length > 0) expect((await api("POST", "/decisions", WRITER_TOKEN, { environment, decisions })).status).toBe(200);
  expect((await api("POST", `/batches/${id}/status`, UPLOAD, {})).status).toBe(200);
}

beforeAll(() => {
  app = createCloudApp({
    projects: [
      { id: "42", owner: "diffplug", name: "selfie", formerNames: ["selfie-hackathon"], defaultBranch: "main", sql: new D1BindingAdapter(env.DB), uploadToken: UPLOAD },
      // Each of these shares the one database, since none of them is ever written to.
      { id: "43", owner: "diffplug", name: "other", defaultBranch: "main", sql: new D1BindingAdapter(env.DB), uploadToken: OTHER_UPLOAD },
      { id: "44", owner: "diffplug", name: "never-set", defaultBranch: "main", sql: new D1BindingAdapter(env.DB), uploadToken: undefined },
      { id: "45", owner: "diffplug", name: "set-empty", defaultBranch: "main", sql: new D1BindingAdapter(env.DB), uploadToken: "" },
      { id: "46", owner: "DiffPlug", name: "Capitals", defaultBranch: "main", sql: new D1BindingAdapter(env.DB), uploadToken: undefined },
      { id: "47", owner: "diffplug", name: "secret", formerNames: ["secret-before"], defaultBranch: "main", listedPrivate: true, sql: new D1BindingAdapter(env.DB), uploadToken: undefined },
    ],
    registry: registry(async () => {
      registryAsked++;
      if (rows instanceof Error) throw rows;
      return rows.filter(({ id }) => !deleted.has(id));
    }, () => clock),
    deletions: {
      ask: async (project, account) => void (deleted.has(project) || deleted.set(project, account)),
      isAsked: async (project) => deleted.has(project),
      isLate: async () => {
        if (deletionIsLate instanceof Error) throw deletionIsLate;
        return deletionIsLate;
      },
    },
    signUps: {
      standingOf: async (account) => standings[account] ?? "stranger",
      ask: async (account) => void (standings[account] ??= "asked"),
      forget: async (account) => {
        if (forgetting instanceof Error) throw forgetting;
        forgotten.push(account);
      },
      add: async ({ id, owner, name, defaultBranch, isPrivate }) => {
        if (rows instanceof Error) throw rows;
        // As the table's two unique indexes do.
        if (!rows.some((row) => row.id === id)) rows = [...rows, { id, owner, name, defaultBranch, formerNames: [], listedPrivate: isPrivate }];
      },
      // As `rename_project` does, with the last to take a name last.
      rename: async ({ id, owner, name }) => {
        if (rows instanceof Error) throw rows;
        const row = rows.find((one) => one.id === id)!;
        const formerNames = [...(row.formerNames ?? []).map((former) => (former.includes("/") ? former : `${row.owner}/${former}`)), `${row.owner}/${row.name}`];
        rows = [...rows.filter((one) => one !== row), { ...row, owner, name, formerNames: formerNames.filter((former) => former.toLowerCase() !== `${owner}/${name}`.toLowerCase()) }];
      },
    },
    registeredObject: (id) => env.PROJECTS.getByName(id) as unknown as RewindableObject,
    lastCopies: async () => {
      if (copies instanceof Error) throw copies;
      return copies;
    },
    bucket: env.BLOBS as R2BucketLike,
    reviewOrigin: ORIGIN,
    storybookSite: STORYBOOKS,
    formerOrigins: [FORMER],
    login: pgstencilLogin({ origin: ORIGIN, auth: fakeAuth, secret: "the-auth-secret", now: () => clock }),
    writerToken: WRITER_TOKEN,
    refusalMs: { anyone: REFUSAL_MS, session: REFUSAL_MS },
    operatorToken: OPERATOR_TOKEN,
    // `actions-tokens.test.ts` checks how a real one is.
    actions: {
      repositoryOf: async (token) => {
        if (token === "job-unchecked") throw new Error("GitHub's keys can't be read");
        const [, id, owner, name] = /^job-of-(\d+)(?:-in-([^/]+)\/(.+))?$/.exec(token) ?? [];
        return id === undefined ? null : { id, named: owner === undefined || name === undefined ? null : { owner, name } };
      },
    },
    passSecret: "the-auth-secret",
    now: () => clock,
    github: {
      isPublic: async ({ id }) => {
        visibilityAsked++;
        whileAsked();
        const says = privateIds;
        const held = holdVisibility;
        holdVisibility = null;
        await held;
        if (says instanceof Error) throw says;
        return !says.includes(id);
      },
      accessOf: async (_repository, accountId) => {
        peopleAsked++;
        if (personTakes > 0) await new Promise((resolve) => setTimeout(resolve, personTakes));
        const says = people[accountId] ?? null;
        if (says instanceof Error) throw says;
        return says;
      },
      administered: async (where, account) => {
        addableAsked++;
        if (installed instanceof Error) throw installed;
        return installed
          .filter(({ admin, installation, owner, name }) => admin === account && ("installation" in where ? installation === where.installation : owner.toLowerCase() === where.owner.toLowerCase() && name.toLowerCase() === where.name.toLowerCase()))
          .map(({ id, owner, name, defaultBranch, isPrivate }) => ({ id, owner, name, defaultBranch, isPrivate }));
      },
      namedNow: async ({ id }) => {
        namesAsked++;
        if (called instanceof Error) throw called;
        return called[id] ?? null;
      },
      hasCommit: async (_repository, sha) => sha !== UNPUSHED,
      postStatus: async (_repository, sha, status, url) => {
        const held = holdStatus;
        holdStatus = null;
        held?.waiting();
        await held?.until;
        statuses.push({ sha, status, url });
      },
      openPullRequests: async () => {
        pullsAsked++;
        const open = await openPulls;
        if (open instanceof Error) throw open;
        return open;
      },
    },
    assets: {
      fetch: async () =>
        clientMissing ? new Response("Not Found", { status: 404 }) : new Response("<!doctype html><html><head><title>Selfie</title></head></html>", { headers: { "content-type": "text/html" } }),
    },
  });
});

describe("the cloud service", () => {
  it("tells a page which project it's in, and lets anyone look", async () => {
    const page = await app.request(`${ORIGIN}/diffplug/selfie/batches/${FIRST}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<meta name="selfie-base" content="/diffplug/selfie">');
    expect(page.headers.get("content-security-policy")).toContain("frame-src https://*.storybooks.test;");
    // A worker takes the policy its own script comes with.
    expect((await app.request(`${ORIGIN}/assets/differ.js`)).headers.get("content-security-policy")).toBe(page.headers.get("content-security-policy"));
    expect((await app.request(`${ORIGIN}/someone/else`)).status).toBe(404);
  });

  it("answers a page whose document can't be read with an error, and never with what the files answered", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    clientMissing = true;
    try {
      const page = await app.request(`${ORIGIN}/diffplug/selfie/batches/${FIRST}`);
      expect(page.status).toBe(500);
      expect(await page.text()).toMatch(/^Something went wrong in the Selfie server\.\nError code: [0-9A-Z]{8}$/);
      expect((logged.mock.calls[0]?.[1] as Error).message).toBe("The client's document answered 404");
    } finally {
      clientMissing = false;
      logged.mockRestore();
    }
  });

  it("takes a batch from CI's token, and from nobody else", async () => {
    expect((await api("PUT", `/batches/${FIRST}`, null, facts(FIRST_SHA))).status).toBe(403);
    expect((await api("PUT", `/batches/${FIRST}`, "wrong", facts(FIRST_SHA))).status).toBe(403);
    expect((await api("PUT", `/batches/${FIRST}`, UPLOAD, facts(UNPUSHED))).status).toBe(409);
    expect((await api("PUT", `/images/${hash}`, UPLOAD, png)).status).toBe(200);
    await pushBatch(FIRST, FIRST_SHA);
  });

  it("takes each project's upload token in that project alone, and none in a project without one", async () => {
    const access = async (project: string, token: string) =>
      (await (await projectApi(project)("GET", "", token)).json()) as { upload: boolean; decide: boolean };
    const putBatch = async (project: string, token: string) => {
      const response = await projectApi(project)("PUT", `/batches/${NEXT}`, token, facts(NEXT_SHA));
      // Without the error's own code, which each answer has a new one of.
      const { error } = (await response.json()) as { error: { code: string; message: string } };
      return { status: response.status, code: error.code, message: error.message };
    };
    expect(await access("43", OTHER_UPLOAD)).toEqual({ view: true, upload: true, decide: false });
    // Another project's token is refused as any wrong one is, saying nothing of where it would work.
    expect(await access("42", OTHER_UPLOAD)).toEqual(await access("42", "wrong"));
    expect(await access("43", UPLOAD)).toEqual(await access("43", "wrong"));
    const wrong = await putBatch("42", "wrong");
    expect(wrong.status).toBe(403);
    expect(await putBatch("42", OTHER_UPLOAD)).toEqual(wrong);
    expect(await putBatch("43", UPLOAD)).toEqual(wrong);
    // A project whose secret is missing or empty takes no upload token at all, but still takes the writer's.
    for (const project of ["44", "45"]) {
      for (const token of [UPLOAD, OTHER_UPLOAD, "undefined"]) expect(await putBatch(project, token)).toEqual(wrong);
      expect((await access(project, WRITER_TOKEN)).upload).toBe(true);
    }
  });

  it("says a new story waits for someone, with a link to the batch", async () => {
    expect(statuses.at(-1)).toEqual({
      sha: FIRST_SHA,
      status: { state: "pending", description: "1 added, waiting for approval" },
      url: `${ORIGIN}/diffplug/selfie/batches/${FIRST}`,
    });
  });

  it("shows anyone the batch, and refuses a decision from CI's token or someone signed out", async () => {
    const view = (await (await review("GET", `/batches/${FIRST}`)).json()) as { actor: string | null; counts: { added: number } };
    expect(view).toMatchObject({ actor: null, counts: { added: 1 } });
    const target = { decision: "approved", renders: [{ story: "a", imageHash: hash }] };
    expect((await review("POST", `/batches/${FIRST}/decisions`, { body: target })).status).toBe(401);
    expect((await api("POST", "/decisions", UPLOAD, { environment: ENV, decisions: [] })).status).toBe(403);
    expect((await (await review("GET", "/images/" + hash)).arrayBuffer()).byteLength).toBe(png.length);
    // The first batch reaches no other batch of main, so there's no base to say what changed since.
    expect(await (await review("GET", `/batches/${FIRST}/since-base`)).json()).toEqual({ base: null, rows: [] });
  });

  it("signs in through GitHub, and only sends you back to this site", async () => {
    const begin = (next: string, origin = ORIGIN) =>
      app.request(`${ORIGIN}/sign-in`, { method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ next }).toString() });
    const page = await app.request(`${ORIGIN}/sign-in?next=/diffplug/selfie`);
    expect(await page.text()).toContain("Sign in with GitHub");
    expect(page.headers.get("content-security-policy")).toContain("form-action 'self' https://github.com");
    expect((await begin("/diffplug/selfie", "https://evil.test")).status).toBe(403);

    const started = await begin("/diffplug/selfie");
    expect(started.status).toBe(303);
    expect(started.headers.get("location")).toBe("https://github.com/login/oauth/authorize?state=s");
    const set = started.headers.getSetCookie();
    expect(set.map((line) => line.split("=")[0])).toEqual(["__Host-pgstencil.csrf", "__Host-pgstencil.state", "__Host-selfie-next"]);
    expect(set[2]).toBe("__Host-selfie-next=%2Fdiffplug%2Fselfie; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure");
    // As a browser resolves it, which drops a tab or a newline, and reads a backslash as a slash.
    for (const elsewhere of ["//evil.test/", "/\\evil.test", "/\t/evil.test", "/\t\\evil.test", "/\n/evil.test", "https://evil.test", "/.//evil.test"])
      expect((await begin(elsewhere)).headers.getSetCookie()[2], JSON.stringify(elsewhere)).toMatch(/^__Host-selfie-next=%2F;/);

    const back = await app.request(`${ORIGIN}/api/auth/callback/github?code=writer&state=s`);
    expect(back.headers.get("location")).toBe(`${ORIGIN}/signed-in`);
    cookie = back.headers.getSetCookie()[0]!.split(";")[0]!;
    const landed = await app.request(`${ORIGIN}/signed-in`, { headers: { cookie: `${cookie}; __Host-selfie-next=%2Fdiffplug%2Fselfie` } });
    expect(landed.headers.get("location")).toBe("/diffplug/selfie");
    expect(landed.headers.getSetCookie()).toEqual(["__Host-selfie-next=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure"]);
    // A cookie someone planted never went through the form, and one that doesn't decode is no path.
    for (const planted of ["https%3A%2F%2Fevil.test", "%2F%09%2Fevil.test", "%2F%09%5Cevil.test", "%2F%0A%2Fevil.test", "%E0%A4%A"]) {
      const sneaky = await app.request(`${ORIGIN}/signed-in`, { headers: { cookie: `${cookie}; __Host-selfie-next=${planted}` } });
      expect(sneaky.status, planted).toBe(303);
      expect(sneaky.headers.get("location"), planted).toBe("/");
    }
    const odd = await app.request(`${ORIGIN}/signed-in`, { headers: { cookie: `${cookie}; __Host-selfie-next=%2F%0Adiffplug%2Fselfie%3Fa%3D1%23b` } });
    expect(odd.headers.get("location")).toBe("/diffplug/selfie?a=1#b");

    const anonymous = await review("GET", `/batches/${FIRST}`, { signedIn: false });
    expect(((await anonymous.json()) as { actor: string | null }).actor).toBeNull();
    const view = await review("GET", `/batches/${FIRST}`, { signedIn: true });
    expect(((await view.json()) as { actor: string | null }).actor).toBe("nedtwigg");
  });

  it("reads a sign-in's form no further than a sign-in needs, whether or not it says its length", async () => {
    // Sent in pieces with nothing saying how many, counting how many were read.
    const unsized = (form: string, padding: number) => {
      const pieces = [new TextEncoder().encode(form), ...Array.from({ length: padding }, () => new Uint8Array(16 * 1024).fill(0x26))];
      let read = 0;
      const body = new ReadableStream<Uint8Array>({ pull: (controller) => (read < pieces.length ? controller.enqueue(pieces[read++]!) : controller.close()) }, { highWaterMark: 0 });
      return { request: app.request(`${ORIGIN}/sign-in`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, duplex: "half" } as RequestInit), read: () => read };
    };
    const large = unsized("next=%2Fdiffplug%2Fselfie", 64);
    const refused = await large.request;
    expect(refused.status).toBe(413);
    expect(await refused.text()).toMatch(/^A sign-in form is never this large\./);
    expect(large.read()).toBeLessThanOrEqual(3);
    const small = unsized("next=%2Fdiffplug%2Fselfie", 0);
    const started = await small.request;
    expect(started.status).toBe(303);
    expect(started.headers.getSetCookie()[2]).toMatch(/^__Host-selfie-next=%2Fdiffplug%2Fselfie;/);
  });

  it("signs anyone in, and lets only someone who can push to the repository decide", async () => {
    const session = (who: string) => `__Host-pgstencil.session_token=${who}`;
    const decide = { decision: "approved", renders: [{ story: "a", imageHash: hash }] };
    for (const [who, login] of [["stranger", "stranger"], ["reader", "reader"]] as const) {
      const landed = await app.request(`${ORIGIN}/signed-in`, { headers: { cookie: `${session(who)}; __Host-selfie-next=%2Fdiffplug%2Fselfie` } });
      expect(landed.headers.get("location")).toBe("/diffplug/selfie");
      expect(signedOut).toEqual([]);
      const view = await review("GET", `/batches/${FIRST}`, { session: session(who) });
      expect(await view.json()).toMatchObject({ actor: null, onlooker: login });
      const refused = await review("POST", `/batches/${FIRST}/decisions`, { session: session(who), body: decide });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ error: { code: "may-not-approve" } });
    }
    expect(await (await review("GET", `/batches/${FIRST}`, { signedIn: true })).json()).toMatchObject({ actor: "nedtwigg", onlooker: null });
    expect(await (await review("GET", `/batches/${FIRST}`)).json()).toMatchObject({ actor: null, onlooker: null });
  });

  it("stops taking decisions from someone within 5 minutes of GitHub saying they can't push, and at once if it can't say by then", async () => {
    const actor = async () => ((await (await review("GET", `/batches/${FIRST}`, { signedIn: true })).json()) as { actor: string | null }).actor;
    const before = people["2924992"]!;
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await actor()).toBe("nedtwigg");
      const asked = peopleAsked;
      expect(await actor()).toBe("nedtwigg");
      expect(peopleAsked).toBe(asked);
      people["2924992"] = new Error("GitHub is down");
      clock += 3 * 60_000;
      expect(await actor()).toBe("nedtwigg");
      clock += 2 * 60_000;
      expect(await actor()).toBeNull();
      expect((await review("POST", `/batches/${FIRST}/decisions`, { signedIn: true, body: { decision: "approved", renders: [{ story: "a", imageHash: hash }] } })).status).toBe(500);
      people["2924992"] = { login: "nedtwigg", view: true, decide: false, admin: false };
      clock += 16_000;
      expect(await actor()).toBeNull();
    } finally {
      people["2924992"] = before;
      clock += 6 * 60_000;
      logged.mockRestore();
    }
  });

  it("answers a sign-out the adapter failed as an error, and never as if the session had ended", async () => {
    const stuck = "__Host-pgstencil.session_token=stuck";
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const answer = await app.request(`${ORIGIN}/sign-out`, { method: "POST", headers: { origin: ORIGIN, cookie: stuck } });
      expect(answer.status).toBe(500);
      expect(answer.headers.get("location")).toBeNull();
      expect(await answer.text()).toMatch(/\nError code: [0-9A-Z]{8}$/);
      expect(logged.mock.calls.filter(([, cause]) => (cause as Error | undefined)?.message === "The adapter's /sign-out answered 500")).toHaveLength(1);
      expect(signedOut).not.toContain("stuck");
    } finally {
      logged.mockRestore();
    }
    // One the adapter does end goes back to the first page.
    const left = await app.request(`${ORIGIN}/sign-out`, { method: "POST", headers: { origin: ORIGIN, cookie: "__Host-pgstencil.session_token=stranger" } });
    expect(left.status).toBe(303);
    expect(left.headers.get("location")).toBe("/");
    expect(left.headers.getSetCookie()).toContain("__Host-pgstencil.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure");
    expect(signedOut).toEqual(["stranger"]);
  });

  it("reaches the auth adapter from outside only through GitHub's callback", async () => {
    for (const [method, path] of [
      ["GET", "/api/auth/csrf"],
      ["GET", "/api/auth/list-accounts"],
      ["POST", "/api/auth/sign-in/social"],
      ["POST", "/api/auth/email-otp/send-verification-otp"],
      ["POST", "/api/auth/sign-in/email-otp"],
      ["GET", "/api/providers"],
    ] as const)
      expect((await app.request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, cookie } })).status, path).toBe(404);
  });

  it("gives every error a code, and logs what went wrong under it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const lineOf = (id: string) => logged.mock.calls.find(([first]) => String(first).startsWith(`Error ${id}: `));
    try {
      const refused = await review("POST", `/batches/${FIRST}/decisions`, { body: { decision: "approved", renders: [{ story: "a", imageHash: hash }] } });
      const { error } = (await refused.json()) as { error: { code: string; id: string } };
      expect(error.code).toBe("not-signed-in");
      expect(error.id).toMatch(/^[0-9A-Z]{8}$/);
      expect(lineOf(error.id)?.[0]).toBe(`Error ${error.id}: 401 for POST /<owner>/<name>/api/batches/${FIRST}/decisions, not-signed-in: Sign in to approve.`);

      const broken = await review("POST", `/batches/${FIRST}/decisions`, { session: "__Host-pgstencil.session_token=broken", body: { decision: "approved", renders: [{ story: "a", imageHash: hash }] } });
      expect(broken.status).toBe(500);
      const internal = ((await broken.json()) as { error: { code: string; id: string } }).error;
      expect(internal.code).toBe("internal");
      // What went wrong stays in the log, under the code the person sees.
      expect((lineOf(internal.id)?.[1] as Error).message).toBe("The adapter's account list answered 500");

      const missing = await app.request(`${ORIGIN}/someone/else`);
      const missingId = /Error code: ([0-9A-Z]{8})/.exec(await missing.text())![1]!;
      expect(lineOf(missingId)?.[0]).toBe(`Error ${missingId}: 404 for GET /<owner>/<name>, no such project, or not for them to see`);
      for (const path of ["/someone/else/tree", "/someone/else/api/stories", "/someone%2Felse/api/stories", "//someone//else", "/api/repositories/someone/else", "/%61pi/repositories/someone/else", "/someone", "/api/repositories/someone", "/api/api/repositories/someone/else", "/api/someone/else", "/assets/someone/else", "/assets-someone/else", "/x/someone/else"]) await app.request(`${ORIGIN}${path}`);
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(/someone|else/);

      for (const how of ["refused", "crash"]) {
        const back = await app.request(`${ORIGIN}/api/auth/callback/github?code=${how}&state=s`);
        expect(back.status).toBe(303);
        const id = /^\/sign-in\?failed=([0-9A-Z]{8})$/.exec(back.headers.get("location") ?? "")?.[1];
        expect(lineOf(id!)?.[0]).toMatch(how === "refused" ? /answered 302, to \/sign-in\?failed=1&error=state_mismatch$/ : /answered 500, GitHub identity request failed$/);
        const page = await app.request(`${ORIGIN}/sign-in?failed=${id}`);
        expect(page.status).toBe(401);
        expect(await page.text()).toContain(`Error code: ${id}`);
      }
      const forged = await (await app.request(`${ORIGIN}/sign-in?failed=%3Cb%3Ehi`)).text();
      expect(forged).toContain("GitHub didn't sign you in.");
      expect(forged).not.toContain("Error code");
    } finally {
      logged.mockRestore();
    }
  });

  it("shows a batch as to someone signed out when the adapter can't say who's asking, and takes no decision from them", async () => {
    const session = "__Host-pgstencil.session_token=broken";
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const anonymous = await (await review("GET", `/batches/${FIRST}`)).json();
      const view = await review("GET", `/batches/${FIRST}`, { session });
      expect(view.status).toBe(200);
      expect(await view.json()).toEqual(anonymous);
      expect(logged.mock.calls.map(([first]) => (first as Error).message)).toEqual(["The adapter's account list answered 500"]);
      const decided = await review("POST", `/batches/${FIRST}/decisions`, { session, body: { decision: "approved", renders: [{ story: "a", imageHash: hash }] } });
      expect(decided.status).toBe(500);
      expect(await (await review("GET", `/batches/${FIRST}`)).json()).toEqual(anonymous);
    } finally {
      logged.mockRestore();
    }
  });

  it("sends a former origin and a former name to where they are now", async () => {
    const moved = await app.request(`${FORMER}/diffplug/selfie-hackathon/batches/${FIRST}?x=1`);
    expect(moved.status).toBe(308);
    expect(moved.headers.get("location")).toBe(`${ORIGIN}/diffplug/selfie-hackathon/batches/${FIRST}?x=1`);
    const renamed = await app.request(`${ORIGIN}/diffplug/selfie-hackathon/batches/${FIRST}?x=1`);
    expect(renamed.status).toBe(308);
    expect(renamed.headers.get("location")).toBe(`/diffplug/selfie/batches/${FIRST}?x=1`);
    const found = (await (await app.request(`${ORIGIN}/api/repositories/diffplug/selfie-hackathon`)).json()) as { project: string };
    expect(found.project).toBe("42");
    expect((await app.request("https://selfie-app.example.workers.dev/diffplug/selfie")).status).toBe(421);
    // An origin includes its scheme: the right hostname over plaintext is no alias for any configured origin.
    expect((await app.request("http://review.test/diffplug/selfie")).status).toBe(421);
    expect((await app.request((await storybookAt("42", hash)).replace("https:", "http:"))).status).toBe(421);
    // Nor is a subdomain that couldn't be a build's.
    for (const host of ["www", "a.b", "0".repeat(31), `x.${"0".repeat(32)}`]) expect((await app.request(`https://${host}.storybooks.test/`)).status, host).toBe(421);
    expect((await app.request("http://hackathon.test/diffplug/selfie")).status).toBe(421);
  });

  it("finds a project however its owner and name are capitalized, and sends a page to the spelling it's listed under", async () => {
    const projectOf = async (repository: string) => ((await (await app.request(`${ORIGIN}/api/repositories/${repository}`)).json()) as { project: string }).project;
    expect(await projectOf("DiffPlug/Selfie")).toBe("42");
    expect(await projectOf("DIFFPLUG/Selfie-Hackathon")).toBe("42");
    // As `selfie push` asks, which says its origin's owner and name in lowercase.
    expect(await projectOf("diffplug/capitals")).toBe("46");
    for (const [asked, listed] of [
      [`/DiffPlug/Selfie/batches/${FIRST}?x=1`, `/diffplug/selfie/batches/${FIRST}?x=1`],
      ["/diffplug/SELFIE-hackathon", "/diffplug/selfie"],
      // Spelled with an escape, which the path keeps and the name is read without.
      [`/diffplug/Selfi%65/batches/${FIRST}?x=1`, `/diffplug/selfie/batches/${FIRST}?x=1`],
      ["/diff%70lug/selfie%2Dhackathon/batches/a%2Fb", "/diffplug/selfie/batches/a%2Fb"],
      // An escape alone, whose name reads as exactly the listed one, which the client still can't route.
      [`/diffplug/selfi%65/batches/${FIRST}`, `/diffplug/selfie/batches/${FIRST}`],
      [`/diffplug/capitals/api/batches/${FIRST}`, `/DiffPlug/Capitals/api/batches/${FIRST}`],
    ]) {
      const page = await app.request(`${ORIGIN}${asked}`);
      expect(page.status, asked).toBe(308);
      expect(page.headers.get("location")).toBe(listed);
    }
    expect((await app.request(`${ORIGIN}/DiffPlug/Capitals`)).status).toBe(200);
  });

  it("turns green when the writer approves, and yellow again while they take it back", async () => {
    const decide = (decision: string) => review("POST", `/batches/${FIRST}/decisions`, { signedIn: true, body: { decision, renders: [{ story: "a", imageHash: hash }] } });
    expect((await decide("approved")).status).toBe(200);
    expect(statuses.at(-1)!.status.state).toBe("success");
    expect((await decide("undone")).status).toBe(200);
    expect(statuses.at(-1)!.status.state).toBe("pending");
    expect((await decide("approved")).status).toBe(200);
    expect(statuses.at(-1)!.status.state).toBe("success");
  });

  it("ends on what a commit reads as last, when an earlier status reaches GitHub after a later one", async () => {
    // As a Worker runs it: a status is posted after its decision is answered, so two of them can cross.
    const background: Promise<unknown>[] = [];
    const executionContext = { waitUntil: (work: Promise<unknown>) => void background.push(work), passThroughOnException: () => undefined, props: {} };
    const decide = async (decision: string) => {
      const body = { decision, renders: [{ story: "a", imageHash: hash }] };
      expect((await review("POST", `/batches/${FIRST}/decisions`, { signedIn: true, body, executionContext })).status).toBe(200);
    };
    const crossed = async (slow: string, quick: string) => {
      let release!: () => void;
      const until = new Promise<void>((resolve) => (release = resolve));
      const waiting = new Promise<void>((resolve) => (holdStatus = { waiting: resolve, until }));
      await decide(slow);
      await waiting;
      await decide(quick);
      await background.at(-1);
      release();
      await Promise.all(background);
      return statuses.findLast(({ sha }) => sha === FIRST_SHA)!.status.state;
    };
    expect(await crossed("undone", "approved")).toBe("success");
    await decide("undone");
    await Promise.all(background);
    expect(await crossed("approved", "undone")).toBe("pending");
    await decide("approved");
    await Promise.all(background);
    expect(statuses.at(-1)!.status.state).toBe("success");
  });

  it("carries an approval to a later commit that reaches it, by the graph CI sent", async () => {
    expect((await api("POST", "/commits", UPLOAD, { commits: [{ sha: NEXT_SHA, parents: [FIRST_SHA] }, { sha: FIRST_SHA, parents: [] }] })).status).toBe(200);
    await pushBatch(NEXT, NEXT_SHA);
    expect(statuses.at(-1)).toMatchObject({ sha: NEXT_SHA, status: { state: "success", description: "1 story matches what's approved" } });
    // Its base is the first batch, whose image it has, so it changed nothing since.
    const since = (await (await review("GET", `/batches/${NEXT}/since-base`)).json()) as { base: { id: string }; rows: unknown[] };
    expect(since.base.id).toBe(FIRST);
    expect(since.rows).toEqual([]);
  });

  it("ignores a stale decision and still posts on an explicit push", async () => {
    const posted = statuses.length;
    const decision = { story: "a", imageHash: hash, decision: "approved", at: 900, gitSha: FIRST_SHA, batchId: FIRST };
    expect((await api("POST", "/decisions", WRITER_TOKEN, { environment: ENV, decisions: [decision] })).status).toBe(200);
    expect(statuses.length).toBe(posted);
    expect((await api("POST", `/batches/${NEXT}/status`, null, {})).status).toBe(403);
    expect((await api("POST", `/batches/${NEXT}/status`, UPLOAD, {})).status).toBe(200);
    expect(statuses.slice(posted).map(({ sha }) => sha)).toEqual([NEXT_SHA]);
  });

  it("tells what a branch changed from what it inherited from the default branch", async () => {
    const [MAIN_SHA, SAME_SHA, OWN_SHA] = ["1".repeat(40), "2".repeat(40), "3".repeat(40)];
    const [changedOnMain, changedOnBranch] = ["7".repeat(64), "8".repeat(64)];
    for (const image of [changedOnMain, changedOnBranch]) expect((await api("PUT", `/images/${image}`, UPLOAD, png)).status).toBe(200);
    const commits = [{ sha: MAIN_SHA, parents: [NEXT_SHA] }, { sha: SAME_SHA, parents: [MAIN_SHA] }, { sha: OWN_SHA, parents: [SAME_SHA] }];
    expect((await api("POST", "/commits", UPLOAD, { commits })).status).toBe(200);
    const statusOf = (sha: string) => statuses.findLast((posted) => posted.sha === sha)!.status;

    // main approves a new story, and changes one it doesn't approve.
    await pushBatch("33333333-3333-4333-8333-333333333333", MAIN_SHA, { images: { a: changedOnMain, b: hash }, approve: ["b"] });
    expect(statusOf(MAIN_SHA)).toEqual({ state: "pending", description: "1 changed, waiting for approval" });

    await pushBatch("44444444-4444-4444-8444-444444444444", SAME_SHA, { images: { a: changedOnMain, b: hash }, branch: "topic" });
    expect(statusOf(SAME_SHA)).toEqual({ state: "pending", description: "Changes nothing from main; 1 inherited change waits for approval" });

    await pushBatch("55555555-5555-4555-8555-555555555555", OWN_SHA, { images: { a: changedOnMain, b: changedOnBranch }, branch: "topic" });
    expect(statusOf(OWN_SHA)).toEqual({ state: "pending", description: "1 changed by this branch, and 1 inherited from main, waiting for approval" });
  });

  it("lists the default branch, then each open pull request, saying what its newest batch's commit does", async () => {
    const [MAIN_SHA, OWN_SHA, NEWER_SHA] = ["1".repeat(40), "3".repeat(40), "9".repeat(40)];
    const pull = (number: number, branch: string, headSha: string, fromFork = false): OpenPullRequest => ({ number, title: `Pull ${number}`, url: `https://github.test/pull/${number}`, branch, headSha, fromFork, draft: false });
    const reviews = async () => ((await (await review("GET", "/reviews")).json()) as { reviews: ReviewsView }).reviews;
    const posted = (sha: string) => statuses.findLast((status) => status.sha === sha)!.status;
    const mainRow = { branch: "main", batch: { id: "33333333-3333-4333-8333-333333333333", gitSha: MAIN_SHA, status: posted(MAIN_SHA) } };

    // GitHub refusing is remembered for a while, so it isn't asked on every look.
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    openPulls = new Error("GitHub is down");
    expect(await reviews()).toEqual({ defaultBranch: mainRow, pullRequests: null });
    openPulls = [];
    expect(await reviews()).toEqual({ defaultBranch: mainRow, pullRequests: null });
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();

    // A pull request from main itself is main's row, and a fork's branch is none of this repository's.
    clock += 16_000;
    openPulls = [pull(7, "topic", NEWER_SHA), pull(8, "unrendered", NEWER_SHA), pull(9, "main", NEWER_SHA, true), pull(10, "main", MAIN_SHA)];
    const listed = await reviews();
    expect(listed.defaultBranch).toEqual(mainRow);
    expect(listed.pullRequests!.map(({ pullRequest, batch }) => [pullRequest.number, batch])).toEqual([
      [7, { id: "55555555-5555-4555-8555-555555555555", gitSha: OWN_SHA, status: posted(OWN_SHA) }],
      [8, null],
      [9, null],
    ]);

    // A batch's page knows its branch's pull request, to send someone there once every image has a decision.
    const context = async (batchId: string) => ((await (await review("GET", `/batches/${batchId}/context`)).json()) as BatchContext).pullRequest?.number ?? null;
    expect(await context("55555555-5555-4555-8555-555555555555")).toBe(7);
    expect(await context(FIRST)).toBe(10);

    // An answer is kept for a minute.
    openPulls = [];
    expect((await reviews()).pullRequests).toHaveLength(3);
    clock += 61_000;
    expect((await reviews()).pullRequests).toEqual([]);
  });

  it("asks GitHub for itself when someone else's asking never ends, and keeps only an answer", async () => {
    const open: OpenPullRequest = { number: 7, title: "Pull 7", url: "https://github.test/pull/7", branch: "topic", headSha: "9".repeat(40), fromFork: false, draft: false };
    const numbers = async () => ((await (await review("GET", "/reviews")).json()) as { reviews: ReviewsView }).reviews.pullRequests?.map(({ pullRequest }) => pullRequest.number);
    clock += 61_000;
    const asked = pullsAsked;
    // What a request canceled while it asks leaves behind: an asking that never settles.
    openPulls = new Promise<never>(() => undefined);
    void review("GET", "/reviews");
    await vi.waitFor(() => expect(pullsAsked).toBe(asked + 1));
    openPulls = [open];
    expect(await numbers()).toEqual([7]);
    expect(pullsAsked).toBe(asked + 2);
    // Kept from then on, for the project's page and a batch's.
    openPulls = [];
    expect(await numbers()).toEqual([7]);
    const context = (await (await review("GET", "/batches/55555555-5555-4555-8555-555555555555/context")).json()) as BatchContext;
    expect(context.pullRequest?.number).toBe(7);
    expect(pullsAsked).toBe(asked + 2);
  });

  it("turns every later commit in a stack green when one low in it is approved, across an upgraded environment", async () => {
    const [low, high] = ["e".repeat(40), "f".repeat(40)];
    const [onLow, onHigh] = ["66666666-6666-4666-8666-666666666666", "77777777-7777-4777-8777-777777777777"];
    expect((await api("POST", "/commits", UPLOAD, { commits: [{ sha: high, parents: [low] }, { sha: low, parents: [] }] })).status).toBe(200);
    await pushBatch(onLow, low, { images: { stacked: hash } });
    await pushBatch(onHigh, high, { images: { stacked: hash }, environment: `${ENV.slice(0, -16)}fedcba9876543210` });
    const newestOf = (sha: string) => statuses.findLast((posted) => posted.sha === sha)?.status.state;
    expect([newestOf(low), newestOf(high)]).toEqual(["pending", "pending"]);

    const posted = statuses.length;
    const approved = await review("POST", `/batches/${onLow}/decisions`, { signedIn: true, body: { decision: "approved", renders: [{ story: "stacked", imageHash: hash }] } });
    expect(approved.status).toBe(200);
    expect(statuses.slice(posted).map(({ sha, status, url }) => [sha, status.state, url])).toEqual([
      [low, "success", `${ORIGIN}/diffplug/selfie/batches/${onLow}`],
      [high, "success", `${ORIGIN}/diffplug/selfie/batches/${onHigh}`],
    ]);
  });

  it("says what a commit and a branch read as from their newest batch of every story, and never from a filtered one pushed after it", async () => {
    const [partialSha, mainSha] = ["4".repeat(40), "5".repeat(40)];
    // Pushed after every other batch here, as their IDs order them at the same start.
    const [whole, filtered, filteredOnMain] = ["88888888-8888-4888-8888-888888888888", "99999999-9999-4999-8999-999999999999", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"];
    const only = (story: string) => ({ patterns: [story], unmatched: [] });
    await pushBatch(whole, partialSha, { images: { kept: hash, waiting: hash }, branch: "partial", approve: ["kept"] });
    await pushBatch(filtered, partialSha, { images: { kept: hash }, branch: "partial", storyFilter: only("kept") });
    expect(statuses.at(-1)).toEqual({ sha: partialSha, status: { state: "pending", description: "1 added, waiting for approval" }, url: `${ORIGIN}/diffplug/selfie/batches/${whole}` });

    clock += 61_000;
    openPulls = [{ number: 11, title: "Pull 11", url: "https://github.test/pull/11", branch: "partial", headSha: partialSha, fromFork: false, draft: false }];
    const reviews = ((await (await review("GET", "/reviews")).json()) as { reviews: ReviewsView }).reviews;
    expect(reviews.pullRequests!.map(({ batch }) => batch?.id)).toEqual([whole]);

    // A commit with only a filtered batch still reads as it, but the project's page stays on main's newest of every story, the stack's top.
    await pushBatch(filteredOnMain, mainSha, { images: { a: hash }, storyFilter: only("a") });
    expect(statuses.at(-1)).toMatchObject({ sha: mainSha, url: `${ORIGIN}/diffplug/selfie/batches/${filteredOnMain}` });
    const stories = (await (await review("GET", "/stories")).json()) as { newestBatchId: string };
    expect(stories.newestBatchId).toBe("77777777-7777-4777-8777-777777777777");
  });

  it("keeps a filtered-only commit pending even if every rendered story is approved", async () => {
    const sha = "d1".repeat(20);
    await pushBatch(crypto.randomUUID(), sha, { approve: ["a"], storyFilter: { patterns: ["a", "typo"], unmatched: ["typo"] } });
    expect(statuses.at(-1)).toMatchObject({ sha, status: { state: "pending", description: expect.stringContaining("Filtered") } });
  });

  it("refreshes a stack once per affected commit when a writer syncs undos, and skips replays", async () => {
    const [left, right, tip] = ["d2".repeat(20), "d3".repeat(20), "d4".repeat(20)];
    const [onLeft, onRight] = [crypto.randomUUID(), crypto.randomUUID()];
    expect((await api("POST", "/commits", UPLOAD, { commits: [{ sha: tip, parents: [left, right] }] })).status).toBe(200);
    await pushBatch(onLeft, left, { approve: ["a"] });
    await pushBatch(onRight, right, { images: { b: hash }, approve: ["b"] });
    await pushBatch(crypto.randomUUID(), tip, { images: { a: hash, b: hash } });
    expect(statuses.at(-1)).toMatchObject({ sha: tip, status: { state: "success" } });

    const decisions = [
      { story: "a", imageHash: hash, decision: "undone", at: 900, gitSha: left, batchId: onLeft },
      { story: "b", imageHash: hash, decision: "undone", at: 901, gitSha: right, batchId: onRight },
    ];
    const posted = statuses.length;
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await api("POST", "/decisions", WRITER_TOKEN, { environment: ENV, decisions })).status).toBe(200);
      expect(statuses.slice(posted).map(({ sha, status }) => [sha, status.state]).sort()).toEqual([[left, "pending"], [right, "pending"], [tip, "pending"]]);
    }
  });

  it("rejects a stale removal together with every image in its decision", async () => {
    const [root, tip] = ["b1".repeat(20), "b2".repeat(20)];
    const batch = crypto.randomUUID();
    await api("POST", "/commits", UPLOAD, { commits: [{ sha: tip, parents: [root] }] });
    await pushBatch(crypto.randomUUID(), root, { images: { gone: hash }, approve: ["gone"] });
    await pushBatch(batch, tip, { images: { new: hash } });
    const decide = (goldenHash: string) => review("POST", `/batches/${batch}/decisions`, {
      signedIn: true,
      body: { decision: "approved", renders: [{ story: "new", imageHash: hash, goldenHash: null }, { story: "gone", imageHash: null, goldenHash }] },
    });
    const stale = await decide("0".repeat(64));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "stale-decision" } });
    expect((await (await review("GET", `/batches/${batch}`)).json())).toMatchObject({ counts: { undecided: 2 } });
    expect((await decide(hash)).status).toBe(200);
  });

  it("serves a kept built Storybook only from an origin no other build has", async () => {
    const file = new TextEncoder().encode("<html>story</html>");
    const fileHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", file))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const build = "d".repeat(64);
    expect(((await (await api("POST", "/storybooks/files/missing", UPLOAD, { hashes: [fileHash] })).json()) as { missing: string[] }).missing).toEqual([fileHash]);
    expect((await api("PUT", `/storybooks/${build}`, UPLOAD, { files: [{ path: "index.html", fileHash }] })).status).toBe(409);
    const gzipped = await gzip(file);
    const putFile = (hash: string, body: Uint8Array, headers: Record<string, string> = { "content-encoding": "gzip" }) => api("PUT", `/storybooks/files/${hash}`, UPLOAD, body, headers);
    // Only gzipped, only gzip, and only bytes that hash to its name once decompressed.
    expect((await putFile(fileHash, file, {})).status).toBe(400);
    expect((await putFile(fileHash, file)).status).toBe(400);
    expect((await putFile("e".repeat(64), gzipped)).status).toBe(400);
    expect((await putFile(fileHash, gzipped)).status).toBe(200);
    expect((await api("PUT", `/storybooks/${build}`, UPLOAD, { files: [{ path: "index.html", fileHash }] })).status).toBe(200);
    expect((await api("POST", `/batches/${FIRST}/storybook`, UPLOAD, { build })).status).toBe(200);

    // As it was sent, whatever the request accepts.
    const at = await storybookAt("42", build);
    const served = await app.request(at);
    expect(served.headers.get("content-encoding")).toBe("gzip");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(gzipped);
    expect(served.headers.get("content-security-policy")).toContain(`frame-ancestors 'self' ${ORIGIN}`);
    // Opened by itself, too, where no frame of the review page's holds it.
    expect(served.headers.get("content-security-policy")).toContain("sandbox allow-scripts allow-same-origin allow-forms; form-action 'none'");
    const { origin, pathname } = new URL(at);
    for (const path of ["/42/api/projects/42", "/api/projects/42", "/sign-in", "/"]) expect((await app.request(`${origin}${path}`)).status, path).toBe(404);
    // Not where they all were once, on the review origin, or at another build's or project's.
    const others = [STORYBOOKS, ORIGIN, await storybookOriginOf(STORYBOOKS, "42", "e".repeat(64)), await storybookOriginOf(STORYBOOKS, "43", build)];
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const other of others) expect((await app.request(`${other}${pathname}`)).status, other).toBe(404);
    quiet.mockRestore();

    const view = (await (await review("GET", `/batches/${FIRST}`)).json()) as { storybook: { url: string; exactStorybook: boolean } };
    expect(view.storybook).toEqual({ url: at, exactStorybook: true });
  });

  it("keeps nothing for a cloud page, and takes no render from one", async () => {
    expect((await review("PUT", "/kept/selfie:notes:", { signedIn: true, body: { value: "[]" } })).status).toBe(403);
    expect((await review("POST", "/renders", { signedIn: true, body: { stories: ["a"] } })).status).toBe(403);
  });

  it("never asks the auth adapter who's looking at an image or a record, since a page asks for hundreds at once", async () => {
    // A session the adapter can't answer for fails a decision, which has to ask.
    const session = "__Host-pgstencil.session_token=broken";
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await review("POST", `/batches/${FIRST}/decisions`, { session, body: { decision: "approved", renders: [{ story: "a", imageHash: hash }] } })).status).toBe(500);
    logged.mockRestore();
    const before = accountLookups;
    expect((await review("GET", `/images/${hash}`, { session })).status).toBe(200);
    expect((await review("POST", "/derived/read", { session, body: { tag: "diff-1", pairs: [{ current: hash, golden: "9".repeat(64) }] } })).status).toBe(200);
    // Answering 200 isn't enough: a read that asked and treated the failure as signed out would answer 200 too.
    expect(accountLookups).toBe(before);
  });

  it("keeps a record a client worked out, unread, and hands anyone a batch's worth in one answer", async () => {
    const pairs = Array.from({ length: 20 }, (_, i) => ({ current: hash, golden: i.toString(16).padStart(64, "0") }));
    const text = (i: number) => `{"not":"read here","i":${i}}`;
    expect((await api("PUT", `/derived/${pairs[0]!.current}/${pairs[0]!.golden}/diff-1`, null, new TextEncoder().encode(text(0)))).status).toBe(403);
    for (const [i, { current, golden }] of pairs.entries()) {
      if (i % 2 === 0) expect((await api("PUT", `/derived/${current}/${golden}/diff-1`, UPLOAD, new TextEncoder().encode(text(i)))).status).toBe(200);
    }
    const read = await review("POST", "/derived/read", { body: { tag: "diff-1", pairs } });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ held: pairs.flatMap((pair, i) => (i % 2 === 0 ? [{ ...pair, text: text(i) }] : [])) });
    expect(await (await review("POST", "/derived/read", { body: { tag: "diff-2", pairs } })).json()).toEqual({ held: [] });
  });

  it("keeps nothing a page worked out, even from the writer, since only selfie ui's page writes one back yet", async () => {
    const pair = { current: hash, golden: "f".repeat(64) };
    for (const signedIn of [false, true]) {
      const refused = await review("PUT", `/derived/${pair.current}/${pair.golden}/diff-1`, { signedIn, body: { differ: 1 } });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ error: { code: "read-only" } });
    }
    expect(await (await review("POST", "/derived/read", { body: { tag: "diff-1", pairs: [pair] } })).json()).toEqual({ held: [] });
  });
});

// On everything the tests above pushed while it was public, as a repository made private takes its past renders with it.
describe("a project whose repository is private", () => {
  const STRANGER = "__Host-pgstencil.session_token=stranger";
  const BUILD = "d".repeat(64);
  const cookiesOf = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]!);
  /** All that an answer says, but for what every error makes anew, and the name that was asked for. */
  const saidBy = async (response: Response, name: string) => ({
    status: response.status,
    headers: [...response.headers],
    // The code first, since a random one can have the name "42" in it, and never part of `%2FSELFIE`.
    body: (await response.text()).replace(/(?<![0-9A-Z%])[0-9A-Z]{8}(?="|$|<|\n)/g, "CODE").replaceAll(name, "NAME"),
  });
  const quietly = async (run: (logged: { readonly mock: { readonly calls: unknown[][] } }) => Promise<void>) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await run(logged);
    } finally {
      logged.mockRestore();
    }
  };

  beforeAll(() => {
    privateIds = ["42"];
    clock += 6 * 60_000;
  });

  it("answers everyone else exactly as if it didn't exist, on every route", () =>
    quietly(async () => {
      const target = { decision: "approved", renders: [{ story: "a", imageHash: hash }] };
      const routes: [method: string, path: string, body?: unknown][] = [
        ["GET", ""], ["GET", `/batches/${FIRST}?x=1`], ["GET", "/api/stories"], ["GET", "/api/reviews"], ["GET", `/api/batches/${FIRST}`], ["GET", `/api/batches/${FIRST}/context`],
        ["GET", `/api/images/${hash}`], ["GET", "/api/nothing"], ["POST", `/api/batches/${FIRST}/decisions`, target], ["POST", "/api/derived/read", { tag: "diff-1", pairs: [] }],
      ];
      for (const cookies of [undefined, STRANGER, "__Host-pgstencil.session_token=broken", "__Host-pgstencil.session_token=stranger; __Host-selfie-view-42=9999999999999-" + "0".repeat(64)]) {
        for (const [method, path, body] of routes) {
          const ask = async (name: string) =>
            saidBy(await app.request(`${ORIGIN}/diffplug/${name}${path}`, {
              method,
              headers: { origin: ORIGIN, "content-type": "application/json", "x-selfie-request": "review-ui", ...(cookies === undefined ? {} : { cookie: cookies }) },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }), name);
          const absent = await ask("nothing");
          expect(absent.status).toBe(404);
          // By its former name and other capitals too, whose redirect would say it's here.
          for (const name of ["selfie", "selfie-hackathon", "SELFIE"]) expect(await ask(name), `${method} ${name}${path}`).toEqual(absent);
        }
      }
      const syncs: [method: string, route: string, body?: unknown][] = [
        ["GET", ""], ["GET", `/images/${hash}`], ["GET", `/batches/${FIRST}/renders`], ["PUT", `/batches/${FIRST}`, facts(FIRST_SHA)],
        ["POST", "/decisions/reached", { environment: ENV, commits: [FIRST_SHA] }], ["POST", "/batches/base", { environment: ENV, branch: "main", gitSha: NEXT_SHA, commits: [FIRST_SHA] }],
      ];
      for (const token of [null, "wrong", OTHER_UPLOAD]) {
        for (const [method, route, body] of syncs) {
          expect(await saidBy(await projectApi("42")(method, route, token, body), "42"), route).toEqual(await saidBy(await projectApi("999")(method, route, token, body), "999"));
        }
        const find = async (name: string) => saidBy(await app.request(`${ORIGIN}/api/repositories/diffplug/${name}`, { headers: token === null ? {} : { authorization: `Bearer ${token}` } }), name);
        expect(await find("selfie")).toEqual(await find("nothing"));
      }
    }), 30_000);

  it("asks the auth adapter as often for a project that doesn't exist, whose limit anyone can run out and see", () =>
    quietly(async () => {
      const asks = async (path: string, session: string) => {
        const before = accountLookups;
        await app.request(`${ORIGIN}${path}`, { headers: { cookie: session } });
        return accountLookups - before;
      };
      for (const session of [STRANGER, "__Host-pgstencil.session_token=broken"])
        for (const path of ["", "/api/stories", `/api/images/${hash}`]) {
          expect(await asks(`/diffplug/selfie${path}`, session)).toBe(1);
          expect(await asks(`/diffplug/nothing${path}`, session)).toBe(1);
        }
      // Nor does the bare origin ask at all.
      expect(await asks("/", STRANGER)).toBe(0);
    }));

  it("protects a refusal and a redirect as it does a page, so another site that opens one learns nothing from what's missing", () =>
    quietly(async () => {
      const ask = (path: string) => app.request(`${ORIGIN}${path}`, { headers: { cookie } });
      const [page, refused, redirected, api] = await Promise.all([ask("/diffplug/selfie"), ask("/diffplug/nothing"), ask("/diffplug/SELFIE"), ask("/diffplug/nothing/api/stories")]);
      expect([page, refused, redirected, api].map(({ status }) => status)).toEqual([200, 404, 308, 404]);
      expect(page.headers.get("cross-origin-opener-policy")).toBe("same-origin");
      for (const name of ["cross-origin-opener-policy", "cross-origin-resource-policy", "content-security-policy", "x-frame-options", "referrer-policy", "cache-control"])
        for (const answer of [refused, redirected, api]) expect(answer.headers.get(name), name).toBe(page.headers.get(name));
      expect(page.headers.get("cache-control")).toBe("no-store");
    }));

  it("sends the bare origin to the first project anyone may see, whoever asks, and names no private one", () =>
    quietly(async () => {
      const home = async (headers: Record<string, string> = {}) => (await app.request(`${ORIGIN}/`, { headers })).headers.get("location");
      expect(await home()).toBe("/diffplug/other");
      expect(await home({ cookie: STRANGER })).toBe("/diffplug/other");
      expect(await home({ cookie })).toBe("/diffplug/other");
      privateIds = ["42", "43", "44", "45", "46"];
      clock += 6 * 60_000;
      for (const headers of [{}, { cookie }] as Record<string, string>[]) expect(await home(headers)).toBe("/sign-in");
      privateIds = ["42"];
      clock += 6 * 60_000;
    }));

  it("answers as if it didn't exist when the auth adapter never answers", () =>
    quietly(async () => {
      const stalled = await app.request(`${ORIGIN}/diffplug/selfie/api/stories`, { headers: { cookie: "__Host-pgstencil.session_token=stalled" } });
      expect(stalled.status).toBe(404);
    }));

  it("gives no pass to someone let in while it was public, even if it's made private before they're answered", () =>
    quietly(async () => {
      privateIds = [];
      clock += 6 * 60_000;
      whileLookedUp = () => {
        privateIds = ["42"];
        clock += 6 * 60_000;
      };
      try {
        const view = await review("GET", `/batches/${FIRST}`, { session: STRANGER });
        expect(((await view.json()) as { storybook: { url: string } }).storybook.url).toBe(await storybookAt("42", BUILD));
      } finally {
        whileLookedUp = () => undefined;
      }
      expect((await app.request(await storybookAt("42", BUILD))).status).toBe(404);
    }));

  it("offers somewhere to sign in, back to what was asked for", () =>
    quietly(async () => {
      const page = await app.request(`${ORIGIN}/diffplug/selfie/batches/${FIRST}?x=1`);
      expect(await page.text()).toContain(`href="/sign-in?next=${encodeURIComponent(`/diffplug/selfie/batches/${FIRST}?x=1`)}"`);
    }));

  it("still takes its own CI's pushes and the writer's token", async () => {
    expect(await (await api("GET", "", UPLOAD)).json()).toEqual({ view: true, upload: true, decide: false });
    expect(await (await api("GET", "", WRITER_TOKEN)).json()).toEqual({ view: true, upload: true, decide: true });
    // What CI compares a new image with, it fetches.
    expect((await api("GET", `/images/${hash}`, UPLOAD)).status).toBe(200);
    const found = await app.request(`${ORIGIN}/api/repositories/diffplug/selfie`, { headers: { authorization: `Bearer ${UPLOAD}` } });
    expect(await found.json()).toEqual({ project: "42" });
  });

  it("refuses anyone no sooner and no later than for a project that doesn't exist, however long GitHub takes, wherever they ask", () =>
    quietly(async () => {
      const pages = (name: string) => [`${ORIGIN}/diffplug/${name}/api/stories`, `${ORIGIN}/diffplug/${name}`, `${ORIGIN}/api/repositories/diffplug/${name}`];
      const asks = [...pages("selfie"), ...pages("nothing"), `${ORIGIN}/api/projects/42`, `${ORIGIN}/api/projects/999`, await storybookAt("42", BUILD), await storybookAt("999", BUILD)];
      try {
        for (const slow of [false, true]) {
          for (const url of asks) {
            clock += 6 * 60_000;
            if (slow) holdVisibility = new Promise((resolve) => setTimeout(resolve, REFUSAL_MS * 20));
            const start = performance.now();
            expect((await app.request(url)).status, url).toBe(404);
            const took = performance.now() - start;
            expect(took, url).toBeGreaterThanOrEqual(REFUSAL_MS - 2);
            expect(took, url).toBeLessThan(REFUSAL_MS * 10);
          }
        }
      } finally {
        holdVisibility = null;
        clock += 6 * 60_000;
      }
    }));

  it("refuses someone signed in no sooner and no later than for a project that doesn't exist, however long GitHub takes", () =>
    quietly(async () => {
      /** What it is, and whether it came no sooner than a refusal is due. */
      const refusal = async (name: string) => {
        const start = performance.now();
        const { status: answer } = await app.request(`${ORIGIN}/diffplug/${name}/api/stories`, { headers: { cookie: STRANGER } });
        return { answer, waited: performance.now() - start >= REFUSAL_MS - 2 };
      };
      try {
        for (const takes of [0, REFUSAL_MS * 20]) {
          personTakes = takes;
          clock += 6 * 60_000;
          const start = performance.now();
          for (const name of ["selfie", "nothing"]) expect(await refusal(name), `${name} ${takes}`).toEqual({ answer: 404, waited: true });
          expect(performance.now() - start).toBeLessThan(REFUSAL_MS * 15);
        }
      } finally {
        personTakes = 0;
        clock += 6 * 60_000;
      }
    }));

  it("shows someone who can read the repository everything, and lets them decide nothing", () =>
    quietly(async () => {
      const session = "__Host-pgstencil.session_token=reader";
      const view = await review("GET", `/batches/${FIRST}`, { session });
      expect(view.status).toBe(200);
      expect(await view.json()).toMatchObject({ actor: null, onlooker: "reader" });
      expect((await review("POST", `/batches/${FIRST}/decisions`, { session, body: { decision: "approved", renders: [{ story: "a", imageHash: hash }] } })).status).toBe(403);
      // What lets them see this one lets them see no other.
      const pass = cookiesOf(view)[0]!;
      const kept = people["2"]!;
      people["2"] = { login: "reader", view: false, decide: false, admin: false };
      try {
        expect((await review("GET", "/stories", { session: `${session}; ${pass}` })).status).toBe(200);
        const elsewhere = (cookies: string) => app.request(`${ORIGIN}/diffplug/secret/api/stories`, { headers: { cookie: cookies } });
        expect((await elsewhere(`${session}; ${pass}`)).status).toBe(404);
        expect((await elsewhere(`${session}; ${pass.replace("view-42", "view-47")}`)).status).toBe(404);
        // Nor this one, once GitHub's answer is 5 minutes old, however lately the cookie was made from it.
        clock += 60_000;
        const later = cookiesOf(await review("GET", "/stories", { session }))[0]!;
        clock += 4 * 60_000;
        expect((await review("GET", "/stories", { session: `${session}; ${later}` })).status).toBe(404);
      } finally {
        people["2"] = kept;
        clock += 6 * 60_000;
      }
    }));

  it("shows the writer everything, asking the auth adapter once in 5 minutes, and never keeping it past their session", () =>
    quietly(async () => {
      const before = accountLookups;
      const page = await app.request(`${ORIGIN}/diffplug/selfie`, { headers: { cookie } });
      expect(page.status).toBe(200);
      expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
      expect(page.headers.getSetCookie()[0]).toMatch(/^__Host-selfie-view-42=\d+-[0-9a-f]{64}; Path=\/; Max-Age=300; HttpOnly; SameSite=Lax; Secure$/);
      const view = cookiesOf(page)[0]!;
      const image = (cookies: string) => app.request(`${ORIGIN}/diffplug/selfie/api/images/${hash}`, { headers: { cookie: cookies } });
      for (let i = 0; i < 5; i++) expect((await image(`${cookie}; ${view}`)).status).toBe(200);
      expect(accountLookups).toBe(before + 1);
      // Alone, as after a sign-out, or with someone else's session.
      expect((await image(view)).status).toBe(404);
      expect((await image(`${STRANGER}; ${view}`)).status).toBe(404);
      // Nor with one that was sent along with the writer's, which is the one that was asked about.
      const both = cookiesOf(await image(`${cookie}; ${STRANGER}`))[0]!;
      expect(both).toMatch(/^__Host-selfie-view-42=/);
      expect((await image(`${STRANGER}; ${both}`)).status).toBe(404);
      const asked = accountLookups;
      clock += 5 * 60_000;
      const again = await image(`${cookie}; ${view}`);
      expect(again.status).toBe(200);
      expect(accountLookups).toBe(asked + 1);
      expect(cookiesOf(again)[0]).not.toBe(view);
    }));

  it("serves its built Storybook only by a link that runs out, good for that one alone", () =>
    quietly(async (logged) => {
      expect((await app.request(await storybookAt("42", BUILD))).status).toBe(404);
      const linked = async () => ((await (await review("GET", `/batches/${FIRST}`, { signedIn: true })).json()) as { storybook: { url: string } }).storybook.url;
      const url = await linked();
      expect(url).toMatch(new RegExp(`^${await storybookOriginOf(STORYBOOKS, "42", BUILD)}/42/\\d+-[0-9a-f]{64}/built-storybooks/${BUILD}/$`));
      // The same when asked again, so a page's frames don't reload.
      expect(await linked()).toBe(url);
      const served = await app.request(url);
      expect(served.status).toBe(200);
      expect(served.headers.get("referrer-policy")).toBe("no-referrer");
      // Or WebKit makes a service worker of a script it has cached, and never asks.
      expect(served.headers.get("vary")).toBe("Service-Worker");
      expect((await app.request(`${url}index.html`)).status).toBe(200);
      expect((await app.request(url.replace("/42/", "/43/"))).status).toBe(404);
      // Another build of the same project, which is there to be opened, but not by this link.
      const other = "c".repeat(64);
      const file = await gzip(new TextEncoder().encode("<html>story</html>"));
      const fileHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("<html>story</html>")))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      expect((await api("PUT", `/storybooks/files/${fileHash}`, UPLOAD, file, { "content-encoding": "gzip" })).status).toBe(200);
      expect((await api("PUT", `/storybooks/${other}`, UPLOAD, { files: [{ path: "index.html", fileHash }] })).status).toBe(200);
      expect((await app.request(url.replace(BUILD, other))).status).toBe(404);
      // Nor at that one's own origin, nor this one, pass and all, from any origin but its own.
      const otherOrigin = await storybookOriginOf(STORYBOOKS, "42", other);
      const { origin, pathname } = new URL(url);
      expect((await app.request(`${otherOrigin}${pathname.replace(BUILD, other)}`)).status).toBe(404);
      for (const elsewhere of [otherOrigin, STORYBOOKS]) expect((await app.request(`${elsewhere}${pathname}`)).status).toBe(404);
      expect(origin).not.toBe(otherOrigin);
      // A log keeps no link that still opens it.
      expect((await app.request(`${url}missing.js`)).status).toBe(404);
      expect(logged.mock.calls.at(-1)?.[0]).toContain(`/42/<pass>/built-storybooks/${BUILD}/…`);
      // Spelled with an escape, it opens it just the same.
      const escaped = url.replace(/(\/\d+)-/, "$1%2D");
      expect((await app.request(escaped)).status).toBe(200);
      for (const spelled of [escaped, escaped.replace("%2D", "%252D")]) {
        expect((await app.request(`${spelled}missing.js`)).status).toBe(404);
        expect(logged.mock.calls.at(-1)?.[0]).toContain("/42/<pass>/");
      }
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(/\d+(-|%(25)*2D)[0-9a-f]{64}/i);
      // A service worker would go on running after the link ran out.
      for (const script of [`${url}index.html`, `${await storybookAt("43", BUILD)}sw.js`])
        for (const headers of [{ "service-worker": "script" }, { "sec-fetch-dest": "serviceworker" }] as Record<string, string>[]) expect((await app.request(script, { headers })).status).toBe(403);
      clock += 2 * 60 * 60_000;
      const late = await app.request(url);
      expect(late.status).toBe(410);
      expect(late.headers.get("cache-control")).toBe("no-store");
    }));

  it("is private if it's listed as private, whatever GitHub says, and GitHub is never asked", () =>
    quietly(async () => {
      privateIds = [];
      clock += 6 * 60_000;
      const asked = visibilityAsked;
      const get = (path: string, headers: Record<string, string> = {}) => app.request(`${ORIGIN}${path}`, { headers });
      for (const name of ["secret", "secret-before", "SECRET"])
        for (const headers of [{}, { cookie: STRANGER }] as Record<string, string>[]) {
          expect((await get(`/diffplug/${name}`, headers)).status).toBe(404);
          expect((await get(`/diffplug/${name}/api/stories`, headers)).status).toBe(404);
          expect((await get(`/api/repositories/diffplug/${name}`, headers)).status).toBe(404);
        }
      for (const token of [null, "wrong", UPLOAD]) expect((await projectApi("47")("GET", "", token)).status).toBe(404);
      expect((await app.request(await storybookAt("47", BUILD))).status).toBe(404);
      expect((await get("/diffplug/secret/api/stories", { cookie })).status).toBe(200);
      expect(visibilityAsked).toBe(asked);
    }));

  it("is hidden again once GitHub hasn't been able to say for 5 minutes that it's public", () =>
    quietly(async () => {
      const status = async () => (await review("GET", "/stories")).status;
      privateIds = [];
      clock += 6 * 60_000;
      expect(await status()).toBe(200);
      const asked = visibilityAsked;
      expect(await status()).toBe(200);
      expect(visibilityAsked).toBe(asked);
      privateIds = new Error("GitHub is down");
      clock += 3 * 60_000;
      // Its last answer still holds.
      expect(await status()).toBe(200);
      expect(visibilityAsked).toBe(asked + 1);
      clock += 2 * 60_000;
      expect(await status()).toBe(404);
      // Asked again soon, since until it answers a public project reads as missing.
      privateIds = [];
      clock += 1000;
      expect(await status()).toBe(404);
      clock += 1000;
      expect(await status()).toBe(200);
      // And when its last answer runs out while GitHub is still being asked.
      privateIds = new Error("GitHub is down");
      clock += 5 * 60_000 - 1000;
      whileAsked = () => void (clock += 5000);
      try {
        expect(await status()).toBe(404);
      } finally {
        whileAsked = () => undefined;
      }
      // And an answer that comes late never replaces one asked for since.
      privateIds = [];
      clock += 6 * 60_000;
      let answer = () => undefined as void;
      holdVisibility = new Promise((resolve) => (answer = resolve));
      const before = visibilityAsked;
      const older = status();
      await vi.waitFor(() => expect(visibilityAsked).toBe(before + 1));
      clock += 1000;
      privateIds = ["42"];
      expect(await status()).toBe(404);
      answer();
      expect(await older).toBe(404);
      expect(await status()).toBe(404);
    }));
});

describe("a GitHub Actions job's token", () => {
  const access = async (project: string, token: string | null) => {
    const response = await projectApi(project)("GET", "", token);
    return [response.status, (await response.text()).replace(/[0-9A-Z]{8}/g, "")];
  };

  it("uploads to its own repository's project alone, private or not, and never decides", async () => {
    for (const project of ["42", "44", "47"]) expect(await access(project, `job-of-${project}`)).toEqual([200, JSON.stringify({ view: true, upload: true, decide: false })]);
    expect((await api("POST", "/decisions", "job-of-42", { environment: ENV, decisions: [] })).status).toBe(403);
    expect(await access("42", "job-of-43")).toEqual(await access("42", "wrong"));
    expect(await access("47", "job-of-42")).toEqual(await access("999", "job-of-42"));
    expect((await app.request(`${ORIGIN}/api/repositories/diffplug/secret`, { headers: { authorization: "Bearer job-of-47" } })).status).toBe(200);
    expect((await app.request(`${ORIGIN}/api/repositories/diffplug/secret`, { headers: { authorization: "Bearer job-of-42" } })).status).toBe(404);
    // A page never takes one.
    expect((await app.request(`${ORIGIN}/diffplug/secret`, { headers: { authorization: "Bearer job-of-47" } })).status).toBe(404);
  });

  it("that can't be checked fails the same way whether or not there's such a project", async () => {
    const failed = await access("47", "job-unchecked");
    expect(failed[0]).toBe(500);
    for (const project of ["42", "999"]) expect(await access(project, "job-unchecked")).toEqual(failed);
    const finding = async (name: string) => (await app.request(`${ORIGIN}/api/repositories/diffplug/${name}`, { headers: { authorization: "Bearer job-unchecked" } })).status;
    expect([await finding("secret"), await finding("never")]).toEqual([500, 500]);
  });
});

describe("a registered project", () => {
  const added: HostedListing = { id: "70", owner: "someone", name: "added", formerNames: ["before"], defaultBranch: "main", listedPrivate: false };
  const page = async (path: string, headers: Record<string, string> = {}) => app.request(`${ORIGIN}${path}`, { headers });
  const lookup = async (name: string, token?: string) => (await app.request(`${ORIGIN}/api/repositories/${name}`, { headers: token === undefined ? {} : { authorization: `Bearer ${token}` } })).status;

  it("is hosted within a minute of being added, in a database of its own, and gone within one of being removed", async () => {
    expect((await page("/someone/added")).status).toBe(404);
    await withRows([added], async () => {
      expect((await page("/someone/added")).status).toBe(200);
      expect((await page("/Someone/before/tree?a=1")).headers.get("location")).toBe("/someone/added/tree?a=1");
      const there = projectApi("70");
      expect((await there("PUT", `/images/${hash}`, "job-of-70", png)).status).toBe(200);
      expect((await there("PUT", `/batches/${FIRST}`, WRITER_TOKEN, facts(FIRST_SHA))).status).toBe(403);
      expect((await there("PUT", `/batches/${FIRST}`, "job-of-70", facts(FIRST_SHA))).status).toBe(200);
      expect((await there("POST", `/batches/${FIRST}/renders`, "job-of-70", { renders: [{ story: "a", imageHash: hash }] })).status).toBe(200);
      expect((await there("POST", `/batches/${FIRST}/finish`, "job-of-70", { count: 1, finishedAt: 600 })).status).toBe(200);
      const batch = await page(`/someone/added/api/batches/${FIRST}`);
      expect(await batch.json()).toMatchObject({ counts: { added: 1 } });
      // Its own CI's does, by the token GitHub gives a job, and no other project's.
      expect((await there("PUT", `/batches/${NEXT}`, "job-of-70", facts(NEXT_SHA))).status).toBe(200);
      expect((await there("PUT", `/batches/${NEXT}`, "job-of-42", facts(NEXT_SHA))).status).toBe(403);
      expect((await there("PUT", `/batches/${NEXT}`, UPLOAD, facts(NEXT_SHA))).status).toBe(403);
    });
    expect((await page("/someone/added")).status).toBe(404);
  });

  it.each([["GitHub says it's private", false], ["it's listed as private, never asking GitHub", true]])("is hidden like any other private one when %s, and shown to someone GitHub lets read it", (_why, listedPrivate) =>
    withRows([{ ...added, listedPrivate }], async () => {
      if (!listedPrivate) privateIds = ["70"];
      try {
        clock += 6 * 60_000;
        const before = visibilityAsked;
        const [hidden, none] = [await page("/someone/added"), await page("/someone/never")];
        const said = async (response: Response) => (await response.text()).replace(/[0-9A-Z]{8}/g, "").replaceAll("added", "never");
        expect(hidden.status).toBe(404);
        expect(await said(hidden)).toBe(await said(none));
        expect(await lookup("someone/added")).toBe(404);
        // Nor is it shown to the operator, whose token is good only for those written down with the Worker.
        expect(await lookup("someone/added", WRITER_TOKEN)).toBe(404);
        expect((await page("/someone/added", { cookie })).status).toBe(200);
        expect(visibilityAsked > before).toBe(!listedPrivate);
      } finally {
        privateIds = [];
        clock += 6 * 60_000;
      }
    }));

  it("is rewound only by the operator's token, only to when it can be, and only if the registry lists it", () =>
    withRows([added], async () => {
      const ask = async (token: string | null, id: string, body: unknown) => {
        const response = await app.request(`${ORIGIN}/api/operator/projects/${id}/rewind`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(token === null ? {} : { authorization: `Bearer ${token}` }) },
          body: JSON.stringify(body),
        });
        return [response.status, ((await response.json()) as { error: { code: string; message: string } }).error.message];
      };
      const time = new Date(clock - 60_000).toISOString();
      for (const token of [null, "", WRITER_TOKEN, UPLOAD]) expect(await ask(token, "70", { time })).toEqual([404, "No such route."]);
      // One hosted but not registered, private or not, is answered as one that isn't hosted.
      const none = await ask(OPERATOR_TOKEN, "71", { time });
      expect(none[0]).toBe(404);
      for (const id of ["42", "47"]) expect(await ask(OPERATOR_TOKEN, id, { time })).toEqual(none);
      const days = (count: number) => new Date(clock - count * 24 * 60 * 60_000).toISOString();
      for (const body of [null, {}, { time: "yesterday" }, { time: 5 }, { time: days(31) }, { time: days(-1) }, { undo: "" }, { time, undo: "a" }]) expect((await ask(OPERATOR_TOKEN, "70", body))[0]).toBe(400);
      // It opens nothing else.
      expect((await projectApi("70")("PUT", `/batches/${NEXT}`, OPERATOR_TOKEN, facts(NEXT_SHA))).status).toBe(403);
    }));

  it("says whether last night's copies are all there, and nothing else, asking at most once a minute", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const hours = (count: number) => clock - count * 60 * 60_000;
      const asked: [LastCopies | null | Error, number][] = [[null, 503], [{ finishedAt: hours(3), failed: 0 }, 200], [{ finishedAt: hours(27), failed: 0 }, 503], [{ finishedAt: hours(3), failed: 1 }, 503], [new Error("down"), 503]];
      for (const [answer, status] of asked) {
        copies = answer;
        clock += 60_000;
        expect((await page("/api/health/copies")).status).toBe(status);
      }
      copies = { finishedAt: clock, failed: 0 };
      expect((await page("/api/health/copies")).status).toBe(503);
    } finally {
      copies = null;
      logged.mockRestore();
    }
  });

  it("is copied whole, and never as a mix of two moments", async () => {
    const object = env.PROJECTS.getByName("70") as unknown as RewindableObject & { copy(id: string): Promise<ReadableStream<Uint8Array>> };
    const lines = (await new Response(await object.copy("70")).text()).trimEnd().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ format: 1, of: "project 70" });
    expect(lines.at(-1)).toMatchObject({ rows: { render_batches: 2, renders: 1, images: 1, schema_version: 1 } });
    // More than one read's worth, so there's a middle to write in.
    const many = { sql: "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60000) INSERT INTO stories (id) SELECT 'a-story-with-quite-a-long-name-' || i FROM n" };
    await object.execute([many]);
    const reader = (await object.copy("70")).getReader();
    await reader.read();
    await object.execute([{ sql: "DELETE FROM stories WHERE id LIKE 'a-story-with%'" }]);
    // Cloudflare says only that the stream was cut off, but never that it ended.
    await expect((async () => {
      while (!(await reader.read()).done);
    })()).rejects.toThrow();
  });

  it("never takes the place of one written down with the Worker", () =>
    withRows([{ ...added, id: "47", owner: "someone", name: "taken" }, { ...added, id: "71", owner: "diffplug", name: "selfie" }], async () => {
      // 47 is listed as private, so nothing the registry says shows it.
      expect((await page("/someone/taken")).status).toBe(404);
      expect((await (await app.request(`${ORIGIN}/api/repositories/diffplug/selfie`)).json()) as unknown).toEqual({ project: "42" });
    }));

  it("is read all at once, however many names are asked for", async () => {
    clock += 60_000;
    const before = registryAsked;
    for (const name of ["a", "b", "c"]) expect(await lookup(`someone/${name}`)).toBe(404);
    expect(registryAsked).toBe(before + 1);
  });

  it("fails alike for one that's private and one that isn't there, while the registry can't be read, and leaves the public ones be", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      rows = new Error("down");
      clock += 61 * 60_000;
      const answers = await Promise.all(["/diffplug/secret", "/diffplug/never"].map(async (path) => {
        const response = await page(path);
        return [response.status, (await response.text()).replace(/[0-9A-Z]{8}/g, "")];
      }));
      expect(answers[0]).toEqual(answers[1]);
      expect(answers[0]![0]).toBe(500);
      expect(await lookup("diffplug/secret")).toBe(await lookup("diffplug/never"));
      expect((await page("/diffplug/selfie")).status).toBe(200);
      expect(await lookup("diffplug/selfie")).toBe(200);
    } finally {
      rows = [];
      clock += 60_000;
      logged.mockRestore();
    }
  });
});

describe("a registered project's limits", () => {
  const listed: HostedListing = { id: "80", owner: "someone", name: "limited", formerNames: [], defaultBranch: "main", listedPrivate: false };
  const there = projectApi("80");
  const TOKEN = "job-of-80";
  /** On GitHub, with no batch here. */
  const UNCHECKED = "9".repeat(40);
  const idOf = (n: number) => `80000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const withRow = (row: Partial<HostedListing>, work: () => Promise<void>) => withRows([{ ...listed, ...row }], work);
  const usage = async () => {
    const page = await (await app.request(`${ORIGIN}/someone/limited/limits`)).text();
    return [...page.matchAll(/<dd>([^<]*?) of /g)].map(([, said]) => said);
  };
  const stories = (count: number, from = 0) => Array.from({ length: count }, (_, i) => ({ story: `s${from + i}`, imageHash: hash }));
  const refusal = async (response: Response) => {
    const { code, message } = ((await response.json()) as { error: { code: string; message: string } }).error;
    return [response.status, { code, message }];
  };
  const object = () => env.PROJECTS.getByName("80") as unknown as RewindableObject;

  it("count each render, new file, and byte once, however often it's sent", () =>
    withRow({}, async () => {
      expect(await usage()).toEqual(["0", "0", "0 MB"]);
      for (let sent = 0; sent < 2; sent++) expect((await there("PUT", `/images/${hash}`, TOKEN, png)).status).toBe(200);
      const [read] = (await object().execute([{ sql: "SELECT renders, files, bytes FROM usage" }])).rows;
      expect(read).toEqual([{ renders: 0, files: 1, bytes: png.length }]);
      expect((await there("PUT", `/batches/${idOf(1)}`, TOKEN, facts(FIRST_SHA))).status).toBe(200);
      for (let sent = 0; sent < 2; sent++) expect((await there("POST", `/batches/${idOf(1)}/renders`, TOKEN, { renders: stories(120) })).status).toBe(200);
      expect((await there("POST", `/batches/${idOf(1)}/renders`, TOKEN, { renders: stories(100, 60) })).status).toBe(200);
      expect((await usage()).slice(0, 2)).toEqual(["160", "1"]);
      expect((await there("POST", `/batches/${idOf(1)}/finish`, TOKEN, { count: 160, finishedAt: 600 })).status).toBe(200);
      // A pair's record, which no table has a row for, and a built Storybook's files and the list of them.
      const record = `/derived/${hash}/${"e".repeat(64)}/diff-1`;
      for (let sent = 0; sent < 2; sent++) expect((await there("PUT", record, TOKEN, new Uint8Array([1, 2, 3]))).status).toBe(200);
      expect((await usage())[1]).toBe("2");
      const text = new TextEncoder().encode("<title>Storybook</title>");
      const file = toHex(await sha256(text));
      const zipped = await gzip(text);
      for (let sent = 0; sent < 2; sent++) {
        expect((await there("PUT", `/storybooks/files/${file}`, TOKEN, zipped, { "content-encoding": "gzip" })).status).toBe(200);
        expect((await there("PUT", `/storybooks/${"d".repeat(64)}`, TOKEN, { files: [{ path: "index.html", fileHash: file }] })).status).toBe(200);
      }
      expect((await usage())[1]).toBe("4");
    }));

  it("refuse a new batch once one's reached, with a red status that says why, and take the rest of one that's begun", async () => {
    await withRow({}, async () => expect((await there("PUT", `/batches/${idOf(2)}`, TOKEN, facts(NEXT_SHA))).status).toBe(200));
    await withRow({ limits: { rendersPerMonth: 160 } }, async () => {
      statuses.length = 0;
      const why = "Uploads are paused until February 1: this project has used its 160 renders for the month";
      // One already checked keeps the status it has.
      expect(await refusal(await there("PUT", `/batches/${idOf(3)}`, TOKEN, facts(FIRST_SHA)))).toEqual([403, { code: "uploads-paused", message: `${why}.` }]);
      expect(statuses).toEqual([]);
      expect((await refusal(await there("PUT", `/batches/${idOf(3)}`, TOKEN, facts(UNCHECKED))))[0]).toBe(403);
      expect(statuses).toEqual([{ sha: UNCHECKED, status: { state: "error", description: why }, url: `${ORIGIN}/someone/limited/limits` }]);
      expect(await (await app.request(`${ORIGIN}/someone/limited/limits`)).text()).toContain(why);
      // The one already begun, and what's already there.
      expect((await there("PUT", `/batches/${idOf(2)}`, TOKEN, facts(NEXT_SHA))).status).toBe(200);
      expect((await there("POST", `/batches/${idOf(2)}/renders`, TOKEN, { renders: stories(1) })).status).toBe(200);
      expect((await there("POST", `/batches/${idOf(2)}/finish`, TOKEN, { count: 1, finishedAt: 600 })).status).toBe(200);
      expect((await app.request(`${ORIGIN}/someone/limited/api/batches/${idOf(1)}`)).status).toBe(200);
    });
  });

  it("start again with the month, but for what's stored", async () => {
    clock += 32 * 24 * 60 * 60_000;
    await withRow({ limits: { rendersPerMonth: 160 } }, async () => {
      expect((await usage()).slice(0, 2)).toEqual(["0", "0"]);
      expect((await there("PUT", `/batches/${idOf(3)}`, TOKEN, facts(FIRST_SHA))).status).toBe(200);
    });
    await withRow({ limits: { storedBytes: 10 } }, async () =>
      expect(await refusal(await there("PUT", `/batches/${idOf(4)}`, TOKEN, facts(FIRST_SHA)))).toEqual([403, { code: "uploads-paused", message: "Uploads are paused: this project has stored its 0 MB." }]));
  });

  it("refuse everything that's stored once a batch already begun has gone too far past one", async () => {
    await withRow({}, async () => {
      const month = new Date(clock).toISOString().slice(0, 7);
      await object().execute([{ sql: "INSERT INTO usage(month, renders) VALUES (?1, 2050000)", params: [month] }]);
      try {
        for (const [method, route, body] of [
          ["PUT", `/images/${hash}`, png],
          ["POST", `/batches/${idOf(3)}/renders`, { renders: stories(1) }],
          ["POST", "/commits", { commits: [] }],
          ["PUT", `/storybooks/files/${hash}`, png],
          ["PUT", `/storybooks/${hash}`, { files: [] }],
          ["PUT", `/derived/${hash}/${hash}/diff-1`, png],
        ] as const) expect((await refusal(await there(method, route, TOKEN, body)))[1], route).toMatchObject({ code: "uploads-paused" });
        // Nothing of whoever may not upload is told it's full.
        expect((await refusal(await there("PUT", `/images/${hash}`, null, png)))[1]).toMatchObject({ code: "not-allowed" });
      } finally {
        await object().execute([{ sql: "DELETE FROM usage WHERE month = ?1", params: [month] }]);
      }
    });
  });

  it("refuse a file that's too large, and any new batch while the operator has paused it", async () => {
    await withRow({ limits: { fileBytes: png.length - 1 } }, async () => {
      expect(await refusal(await there("PUT", `/images/${hash}`, TOKEN, png))).toEqual([413, { code: "image-too-large", message: `This server takes images of at most ${png.length - 1} bytes.` }]);
      // With the code on which a push goes on without its built Storybook.
      expect(await refusal(await there("PUT", `/storybooks/${hash}`, TOKEN, { files: [{ path: "index.html", fileHash: hash }] }))).toMatchObject([413, { code: "file-too-large" }]);
    });
    await withRow({ uploadsPaused: true }, async () => {
      statuses.length = 0;
      expect((await refusal(await there("PUT", `/batches/${idOf(5)}`, TOKEN, facts(UNCHECKED))))[0]).toBe(403);
      expect(statuses).toMatchObject([{ status: { state: "error", description: "Uploads are paused: Selfie's operator has paused them for this project" } }]);
      // One that's not on GitHub yet is refused for that, with no status to say it on.
      expect((await refusal(await there("PUT", `/batches/${idOf(6)}`, TOKEN, facts(UNPUSHED))))[1]).toMatchObject({ code: "commit-not-pushed" });
      expect(statuses.length).toBe(1);
    });
  });

  it("are shown to whoever may see the project, and to nobody else", async () => {
    await withRow({ listedPrivate: true }, async () => {
      expect((await app.request(`${ORIGIN}/someone/limited/limits`)).status).toBe(404);
      expect((await app.request(`${ORIGIN}/someone/limited/limits`, { headers: { cookie: "__Host-pgstencil.session_token=reader" } })).status).toBe(200);
    });
  });
});

describe("deleting a project", () => {
  const listed: HostedListing = { id: "95", owner: "Someone", name: "leaving", formerNames: [], defaultBranch: "main", listedPrivate: false };
  const PAGE = "/Someone/leaving/delete";
  const TOKEN = "job-of-95";
  const there = projectApi("95");
  const as = (session: string | null): Record<string, string> => (session === null ? {} : { cookie: `__Host-pgstencil.session_token=${session}` });
  const get = (path = PAGE, session: string | null = "writer") => app.request(`${ORIGIN}${path}`, { headers: as(session) });
  const post = (repository: string, session: string | null = "writer", { path = PAGE, origin = ORIGIN } = {}) =>
    app.request(`${ORIGIN}${path}`, { method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded", ...as(session) }, body: new URLSearchParams({ repository }).toString() });
  const object = (id = "95") => env.PROJECTS.getByName(id) as unknown as RewindableObject & { erase(): Promise<void> };
  const tables = async (id = "95") => (await object(id).execute([{ sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'" }])).rows[0]!.length;
  const keysOf = async (id: string) => (await env.BLOBS.list({ prefix: `projects/${id}/` })).objects.length;
  const withListed = (work: () => Promise<void>, addedAt = "2026-12-01") =>
    withRows([{ ...listed, addedAt }], async () => {
      try {
        await work();
      } finally {
        deleted.clear();
      }
    });

  it("is offered to whoever GitHub says administers it now, and to nobody else", () =>
    withListed(async () => {
      expect((await get(PAGE, null)).headers.get("location")).toBe("/sign-in?next=%2FSomeone%2Fleaving%2Fdelete");
      expect((await post("someone/leaving", null)).status).toBe(303);
      for (const session of ["reader", "stranger"]) {
        expect(await (await get(PAGE, session)).text()).toContain("Only an admin");
        expect((await post("someone/leaving", session)).status).toBe(403);
      }
      const page = await get();
      expect(await page.text()).toContain("Type Someone/leaving to delete it");
      // Its form can post, which no other page of a project's can.
      expect(page.headers.get("content-security-policy")).toContain("form-action 'self'");
      // Under `no-referrer` a browser posts it with `Origin: null`, which is refused, and which only a real one shows.
      expect(page.headers.get("referrer-policy")).toBe("same-origin");
      expect((await post("someone/leaving", "writer", { origin: "null" })).status).toBe(403);
      expect(page.headers.get("cache-control")).toBe("no-store");
      // Whoever just lost it, whatever was held of them.
      const kept = people["2924992"]!;
      people["2924992"] = { login: "nedtwigg", view: true, decide: true, admin: false };
      try {
        expect((await post("someone/leaving")).status).toBe(403);
      } finally {
        people["2924992"] = kept;
      }
      expect((await post("someone/leaving", "writer", { origin: "https://evil.test" })).status).toBe(403);
      expect((await post("leaving")).status).toBe(422);
      expect(deleted.size).toBe(0);
      expect(await (await get("/Someone/leaving/limits", null)).text()).toContain(PAGE);
    }));

  it("isn't there for one that's listed with the Worker, and says nothing of one that can't be seen", async () => {
    expect((await get("/diffplug/selfie/delete")).status).toBe(404);
    expect((await post("diffplug/selfie", "writer", { path: "/diffplug/selfie/delete" })).status).toBe(404);
    const refused = async (name: string) => {
      const answer = await get(`/diffplug/${name}/delete`, "stranger");
      return [answer.status, (await answer.text()).replaceAll(name, "").replace(/Error code: \w+/, ""), [...answer.headers].filter(([key]) => key !== "date")];
    };
    expect(await refused("secret")).toEqual(await refused("never"));
    expect(deleted.size).toBe(0);
  });

  it("hides it at once, and lets nothing in until it's erased, or brought back", () =>
    withListed(async () => {
      expect((await there("PUT", `/images/${hash}`, TOKEN, png)).status).toBe(200);
      const answer = await post(" someone/Leaving ");
      expect([answer.status, await answer.text()]).toEqual([200, expect.stringContaining("Project deleted")]);
      // So whichever Worker this browser reaches next reads the registry again.
      expect(answer.headers.getSetCookie()[0]).toMatch(/^__Host-selfie-added=\d+-/);
      expect([...deleted]).toEqual([["95", "2924992"]]);
      expect((await get("/Someone/leaving")).status).toBe(404);
      expect((await get()).status).toBe(404);
      expect((await there("PUT", `/images/${hash}`, TOKEN, png)).status).toBe(404);
      installed = [{ id: "95", owner: "Someone", name: "leaving", defaultBranch: "main", isPrivate: false, admin: "2924992", installation: "9" }];
      try {
        const again = await post("someone/leaving", "writer", { path: "/new" });
        expect([again.status, await again.text()]).toEqual([422, expect.stringContaining("still being erased")]);
      } finally {
        installed = [];
      }
      deleted.clear();
      clock += 60_000;
      expect((await get("/Someone/leaving", null)).status).toBe(200);
      expect((await there("POST", "/images/missing", TOKEN, { hashes: [hash] })).status).toBe(200);
      expect(await keysOf("95")).toBe(1);
    }));

  it("erases its database and its objects, and only then its row, and nobody else's", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const at of ["95/a", "95/b/c", "95/d", "950/a", "42/kept"]) await env.BLOBS.put(`projects/${at}`, "x");
      expect(await tables()).toBeGreaterThan(0);
      const forgotten: string[] = [];
      const forget = async (id: string) => {
        expect([await keysOf(id), await tables(id)]).toEqual([0, 0]);
        forgotten.push(id);
      };
      const two = { list: ({ prefix }: { prefix: string }) => env.BLOBS.list({ prefix, limit: 2 }), delete: (keys: string[]) => env.BLOBS.delete(keys) };
      const common = { object, forget, bucket: two, isElsewhere: (id: string) => id === "42" };
      // With no time left after the first two objects, it's still due.
      let time = 0;
      await eraseDue({ ...common, due: async () => ["95"], now: () => (time += 5 * 60_000) });
      expect(forgotten).toEqual([]);
      expect(await keysOf("95")).toBeGreaterThan(0);
      // One that fails doesn't keep the others.
      const object95 = (id: string) => (id === "96" ? { erase: () => Promise.reject(new Error("down")) } : object(id));
      await eraseDue({ ...common, object: object95, due: async () => ["42", "96", "95"] });
      expect(forgotten).toEqual(["95"]);
      expect([await keysOf("950"), await keysOf("42") > 0]).toEqual([1, true]);
      expect(errors.mock.calls.map(([line]) => line)).toEqual(["Project 42 wasn't erased: It's written down with the Worker too", "Project 96 wasn't erased: down"]);
    } finally {
      logged.mockRestore();
      errors.mockRestore();
    }
    // Added again, it begins with nothing.
    clock += 60_000;
    await withListed(async () => {
      expect(await (await there("POST", "/images/missing", TOKEN, { hashes: [hash] })).json()).toEqual({ missing: [hash] });
    }, "2026-12-29");
  });

  it("is noticed when it's late, or can't be known", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const [says, status] of [[false, 200], [true, 503], [new Error("down"), 503]] as const) {
        deletionIsLate = says;
        clock += 60_000;
        expect((await get("/api/health/deletions", null)).status).toBe(status);
      }
    } finally {
      deletionIsLate = false;
      logged.mockRestore();
    }
  });
});

describe("someone's own account", () => {
  const at = (method: "GET" | "POST", session: string | null, headers: Record<string, string> = { origin: ORIGIN }) =>
    app.request(`${ORIGIN}/account`, { method, headers: { ...headers, ...(session === null ? {} : { cookie: `__Host-pgstencil.session_token=${session}` }) } });

  it("is deleted only by whoever's session it is, from this site, and ends that session", async () => {
    forgotten.length = 0;
    for (const method of ["GET", "POST"] as const) expect((await at(method, null)).headers.get("location")).toBe("/sign-in?next=/account");
    const page = await at("GET", "stranger");
    expect(await page.text()).toContain("Delete my account");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect((await at("POST", "stranger", { origin: "https://evil.test" })).status).toBe(403);
    await at("POST", "stranger", { "sec-fetch-site": "cross-site" });
    expect(forgotten).toEqual([]);
    const answer = await at("POST", "stranger");
    expect(await answer.text()).toContain("Account deleted");
    expect(answer.headers.getSetCookie()).toContain("__Host-pgstencil.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure");
    expect(forgotten).toEqual(["1"]);
  });

  it("says it's deleted only if it is, whether or not the adapter then signs it out", async () => {
    forgotten.length = 0;
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await (await at("POST", "stuck")).text()).toContain("Account deleted");
      expect(forgotten).toEqual(["1"]);
      forgetting = new Error("down");
      const before = signedOut.length;
      expect((await at("POST", "stranger")).status).toBe(500);
      expect(signedOut.length).toBe(before);
    } finally {
      forgetting = null;
      logged.mockRestore();
    }
  });
});

describe("a visit another site sent", () => {
  const visit = (path: string, from: string | null, session = "writer") =>
    app.request(`${ORIGIN}${path}`, { headers: { cookie: `__Host-pgstencil.session_token=${session}`, ...(from === null ? {} : { "sec-fetch-site": from }) } });

  it("gets one page that opens the address again, before anything is looked up", async () => {
    const said = async (path: string, from: string, session?: string) => {
      const before = registryAsked;
      const answer = await visit(path, from, session);
      expect(registryAsked).toBe(before);
      const headers = [...answer.headers].filter(([name]) => name !== "content-length");
      return [answer.status, headers, (await answer.text()).replaceAll(path.replaceAll("&", "&amp;"), "")];
    };
    clock += 61_000;
    for (const from of ["cross-site", "same-site"]) {
      const never = await said("/diffplug/never", from);
      expect(never[0]).toBe(200);
      expect(never[2]).toContain('http-equiv="refresh" content="0;url="');
      expect(Object.fromEntries(never[1] as [string, string][])).toMatchObject({ "cross-origin-opener-policy": "same-origin", "cache-control": "no-store" });
      for (const path of ["/diffplug/secret", "/diffplug/selfie", "/diffplug/secret/batches/x?a=1&b=2", "/diffplug/secret/api/reviews"]) expect(await said(path, from), path).toEqual(never);
      expect(await said("/diffplug/secret", from, "stranger")).toEqual(never);
    }
    expect(await (await visit("/new?installation_id=9", "cross-site")).text()).toContain('content="0;url=/new?installation_id=9"');
  });

  it("gets the same whatever its method, before anything is looked up", async () => {
    const send = async (path: string, method: string, from: string) => {
      const before = registryAsked;
      const answer = await app.request(`${ORIGIN}${path}`, { method, headers: { cookie: "__Host-pgstencil.session_token=writer", origin: "https://lib.selfie.dev", "sec-fetch-site": from } });
      expect(registryAsked).toBe(before);
      return [answer.status, (await answer.text()).replaceAll(path, "")];
    };
    clock += 61_000;
    for (const from of ["cross-site", "same-site"]) {
      for (const method of ["HEAD", "POST", "PUT", "DELETE", "OPTIONS"]) {
        const never = await send("/diffplug/never/api/derived/read", method, from);
        expect(never[0], method).toBe(200);
        expect(await send("/diffplug/secret/api/derived/read", method, from), method).toEqual(never);
      }
    }
  });

  it("is let on from here, from the address bar, and from a browser that doesn't say", async () => {
    for (const from of ["same-origin", "none", null]) expect(await (await visit("/diffplug/selfie", from)).text(), String(from)).toContain("selfie-base");
  });
});

describe("a push from a repository that was renamed", () => {
  const before: HostedListing = { id: "85", owner: "getcastle", name: "castle", formerNames: [], defaultBranch: "main", listedPrivate: false };
  const NOW = { id: "85", owner: "playcastle", name: "castle" };
  const JOB = "job-of-85-in-playcastle/castle";
  const find = async (name: string, token = JOB) => {
    const response = await app.request(`${ORIGIN}/api/repositories/${name}`, { headers: { authorization: `Bearer ${token}` } });
    return response.status === 200 ? ((await response.json()) as { project: string }).project : response.status;
  };
  const renamed = (work: () => Promise<void>, listed: readonly HostedListing[] = [before]) =>
    withRows(listed, async () => {
      called = { "85": NOW };
      namesAsked = 0;
      try {
        await work();
      } finally {
        called = {};
      }
    });

  it("is taken, keeps all the project had, and sends old links to the new name", () =>
    renamed(async () => {
      const there = projectApi("85");
      expect((await there("PUT", `/images/${hash}`, "job-of-85-in-getcastle/castle", png)).status).toBe(200);
      expect(namesAsked).toBe(0);
      expect(await find("playcastle/castle")).toBe("85");
      expect((await there("PUT", `/batches/${FIRST}`, JOB, facts(FIRST_SHA))).status).toBe(200);
      expect((await there("POST", `/batches/${FIRST}/renders`, JOB, { renders: [{ story: "a", imageHash: hash }] })).status).toBe(200);
      expect((await there("POST", `/batches/${FIRST}/finish`, JOB, { count: 1, finishedAt: 600 })).status).toBe(200);
      expect((await there("POST", `/batches/${FIRST}/status`, JOB, {})).status).toBe(200);
      expect(statuses.at(-1)?.url).toBe(`${ORIGIN}/playcastle/castle/batches/${FIRST}`);
      // GitHub was asked once, for all of that.
      expect(namesAsked).toBe(1);
      expect(rows).toEqual([{ ...before, owner: "playcastle", formerNames: ["getcastle/castle"] }]);
      const old = await app.request(`${ORIGIN}/getcastle/castle/batches/${FIRST}?a=1`);
      expect([old.status, old.headers.get("location")]).toEqual([308, `/playcastle/castle/batches/${FIRST}?a=1`]);
      expect(await find("getcastle/castle", "")).toBe("85");
    }));

  it("is taken by a Worker whose list is from before another one followed it, at any route, without asking GitHub", () =>
    renamed(async () => {
      expect(await find("getcastle/castle", "")).toBe("85");
      rows = [{ ...before, owner: "playcastle", formerNames: ["getcastle/castle"] }];
      expect((await projectApi("85")("PUT", `/images/${hash}`, JOB, png)).status).toBe(200);
      expect((await app.request(`${ORIGIN}/playcastle/castle`)).status).toBe(200);
      expect(namesAsked).toBe(0);
    }));

  it("is taken under a name another project had, which goes on with its own", () =>
    renamed(async () => {
      expect(await find("playcastle/castle")).toBe("85");
      expect((await projectApi("86")("GET", "", "job-of-86")).status).toBe(200);
      // And the one that had it is found again once its own CI says what it's called.
      called = { "86": { id: "86", owner: "playcastle", name: "older" } };
      expect(await find("playcastle/older", "job-of-86-in-playcastle/older")).toBe("86");
      expect(await find("playcastle/castle")).toBe("85");
    }, [before, { ...before, id: "86", owner: "playcastle" }]));

  it("changes nothing unless GitHub says so, of a registered project, to that repository's own job", () =>
    renamed(async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        // No job's, another repository's, one that doesn't say its name, and one whose project isn't here.
        for (const token of ["", WRITER_TOKEN, "job-of-43-in-playcastle/castle", "job-of-85", "job-of-999-in-playcastle/castle"]) expect(await find("playcastle/castle", token), token).toBe(404);
        // Nor does one take a name the Worker's own code keeps.
        expect(await find("diffplug/selfie", "job-of-85-in-diffplug/selfie")).toBe("42");
        expect(namesAsked).toBe(0);
        // The App isn't installed where it is now.
        called = {};
        expect(await find("playcastle/castle")).toBe(404);
        clock += 10_000;
        called = new Error("down");
        expect(await find("playcastle/castle")).toBe(404);
        called = { "85": { id: "85", owner: "diffplug", name: "selfie-hackathon" } };
        expect(await find("playcastle/castle")).toBe(404);
        // The name is what GitHub says, and never what the token does.
        clock += 10_000;
        called = { "85": { id: "85", owner: "getcastle", name: "castle" } };
        expect(await find("playcastle/castle")).toBe(404);
        expect(rows).toEqual([before]);
        expect(namesAsked).toBe(4);
      } finally {
        logged.mockRestore();
      }
    }));
});

describe("adding a repository", () => {
  const WRITER = "2924992";
  const as = (session: string | null): Record<string, string> => (session === null ? {} : { cookie: `__Host-pgstencil.session_token=${session}` });
  const get = (path: string, session: string | null = "writer", more = "") => app.request(`${ORIGIN}${path}`, { headers: session === null ? {} : { cookie: as(session).cookie + more } });
  const post = (fields: Record<string, string>, session: string | null = "writer", origin = ORIGIN) =>
    app.request(`${ORIGIN}/new`, { method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded", ...as(session) }, body: new URLSearchParams(fields).toString() });
  const repository = (id: string, name: string, more: { admin?: string; isPrivate?: boolean; installation?: string } = {}) => ({ id, owner: "Someone", name, defaultBranch: "main", isPrivate: false, admin: WRITER, installation: "9", ...more });
  const withInstalled = async (there: typeof installed, work: () => Promise<void>) => {
    installed = there;
    clock += 60_000;
    try {
      await work();
    } finally {
      installed = [];
      rows = [];
      clock += 60_000;
    }
  };

  it("sends someone signed out to sign in, and back", async () => {
    expect((await get("/new?installation_id=9&setup_action=install", null)).headers.get("location")).toBe("/sign-in?next=%2Fnew%3Finstallation_id%3D9%26setup_action%3Dinstall");
    expect((await post({ repository: "someone/mine" }, null)).headers.get("location")).toBe("/sign-in?next=/new");
    expect((await post({ repository: "someone/mine" }, "writer", "https://evil.test")).status).toBe(403);
  });

  it("lets in nobody the operator hasn't invited, and takes their asking", () =>
    withInstalled([repository("80", "mine", { admin: "1" })], async () => {
      const before = addableAsked;
      expect(await (await get("/new?installation_id=9", "stranger")).text()).toContain("Ask to join");
      expect((await post({ repository: "someone/mine" }, "stranger")).headers.get("location")).toBe("/new");
      expect(standings["1"]).toBeUndefined();
      await post({ ask: "1", repository: "someone/mine" }, "stranger");
      expect(standings["1"]).toBe("asked");
      expect(await (await get("/new", "stranger")).text()).toContain("You’ve asked to join");
      await post({ repository: "someone/mine" }, "stranger");
      expect(rows).toEqual([]);
      expect(addableAsked).toBe(before);
    }));

  it("lists what they administer where they've installed the App, and nothing of anyone else's", () =>
    withInstalled([repository("80", "mine"), repository("81", "hidden", { isPrivate: true }), repository("82", "theirs", { admin: "1", installation: "10" }), repository("83", "also-theirs", { admin: "1" })], async () => {
      const page = await get("/new?installation_id=9");
      expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(page.headers.get("cache-control")).toBe("no-store");
      const text = await page.text();
      expect(text).toContain('value="Someone/mine"');
      expect(text).toContain("Someone/hidden");
      expect(text).not.toContain('value="Someone/hidden"');
      expect(text).not.toContain("theirs");
      // Someone else's installation reads as one that isn't there.
      expect(await (await get("/new?installation_id=10")).text()).toBe(await (await get("/new?installation_id=11")).text());
    }));

  it("hosts one at once in the browser that added it, though the list there is from before, and takes its uploads", () =>
    withInstalled([repository("80", "mine")], async () => {
      expect((await get("/someone/mine", null)).status).toBe(404);
      const added = await post({ repository: " https://github.com/someone/mine.git " });
      expect([added.status, added.headers.get("location")]).toEqual([303, "/Someone/mine"]);
      // The browser that added it is offered its page, and not to add it again.
      const listed = await (await get("/new?installation_id=9", "writer", `; ${added.headers.getSetCookie()[0]!.split(";")[0]}`)).text();
      expect(listed).toContain('href="/Someone/mine"');
      expect(listed).not.toContain('value="Someone/mine"');
      expect(rows).toEqual([{ id: "80", owner: "Someone", name: "mine", defaultBranch: "main", formerNames: [], listedPrivate: false }]);
      const [set] = added.headers.getSetCookie();
      expect(set).toMatch(/^__Host-selfie-added=\d+-[0-9a-f]{64}; Path=\/; Max-Age=120; HttpOnly; SameSite=Lax; Secure$/);
      expect((await get("/Someone/mine", null)).status).toBe(200);
      expect((await projectApi("80")("PUT", `/images/${hash}`, "job-of-80", png)).status).toBe(200);
      // Adding it again only opens it.
      expect((await post({ repository: "someone/mine" })).headers.get("location")).toBe("/Someone/mine");
      expect(rows).toHaveLength(1);

      // As another Worker sees it, whose list is from just before, whatever's asked for, and only with a cookie this service signed.
      const cookiePair = set!.split(";")[0]!;
      const kept = rows;
      rows = [];
      clock += 60_000;
      expect((await get("/Someone/mine", null)).status).toBe(404);
      rows = kept;
      const asked = registryAsked;
      expect((await app.request(`${ORIGIN}/Someone/mine`, { headers: { cookie: cookiePair.replace(/.$/, "x") } })).status).toBe(404);
      expect(registryAsked).toBe(asked);
      const later = (await post({ repository: "someone/mine" })).status;
      expect(later).toBe(303);
    }));

  it("reads the list again for the browser that just added to it, for a project that's there and one that isn't", () =>
    withInstalled([repository("80", "mine")], async () => {
      clock += 1;
      const [set] = (await post({ repository: "someone/mine" })).headers.getSetCookie();
      const headers = { cookie: set!.split(";")[0]! };
      const readsAgain = async (path: string) => {
        const before = registryAsked;
        await app.request(`${ORIGIN}${path}`, { headers });
        return registryAsked - before;
      };
      expect(await readsAgain("/Someone/mine")).toBe(await readsAgain("/Someone/never"));
      clock += 120_000;
      await get("/Someone/mine", null);
      expect(await readsAgain("/Someone/mine")).toBe(0);
    }));

  it("refuses alike whatever isn't theirs to add, and never takes a private one or a name the Worker's code holds", () =>
    withInstalled([repository("80", "theirs", { admin: "1" }), repository("81", "hidden", { isPrivate: true }), { ...repository("82", "x"), owner: "diffplug", name: "selfie-hackathon" }, { ...repository("42", "x"), owner: "diffplug", name: "selfie" }], async () => {
      const said = async (name: string) => {
        const response = await post({ repository: name });
        return [response.status, (await response.text()).replaceAll(name, "")];
      };
      expect(await said("someone/theirs")).toEqual(await said("someone/never"));
      expect((await said("someone/theirs"))[0]).toBe(422);
      expect((await said("someone/hidden"))[1]).toContain("only public repositories");
      expect(await said("diffplug/selfie-hackathon")).toEqual(await said("diffplug/never"));
      for (const name of ["", "someone", "someone/..", "someone/a/b", "https://evil.test/someone/mine", "<b>/x"]) expect((await said(name))[1], name).toContain("owner and name");
      // One that's here already, whoever listed it, only opens.
      expect((await post({ repository: "diffplug/selfie" })).headers.get("location")).toBe("/diffplug/selfie");
      expect(rows).toEqual([]);
    }));

  it("gives a name to the repository that has it now, whatever had it before", () =>
    withInstalled(["secret", "secret-before", "stale", "stale-before", "free"].map((name, i) => ({ ...repository(String(90 + i), name), owner: "diffplug" })), async () => {
      rows = [{ id: "89", owner: "diffplug", name: "Stale", formerNames: ["stale-before"], defaultBranch: "main", listedPrivate: true }];
      for (const [i, name] of ["secret", "secret-before", "stale", "stale-before", "free"].entries()) {
        const added = await post({ repository: `diffplug/${name}` });
        expect([added.status, added.headers.get("location"), await added.text()], name).toEqual([303, `/diffplug/${name}`, ""]);
        expect((await get(`/diffplug/${name}`, null)).status, name).toBe(200);
        // Under its own ID, so the one before keeps everything it holds.
        expect((await projectApi(String(90 + i))("PUT", `/images/${hash}`, `job-of-${90 + i}`, png)).status, name).toBe(200);
      }
      expect(rows).toHaveLength(6);
    }));

  it("has one that was renamed answer to its new name, and its old one send there, for its admin alone", () =>
    withInstalled([{ ...repository("80", "mine"), owner: "Renamed" }, { ...repository("81", "theirs", { admin: "1" }), owner: "Renamed" }], async () => {
      const row = (id: string, name: string): HostedListing => ({ id, owner: "Someone", name, formerNames: [`${name}-before`], defaultBranch: "main", listedPrivate: false });
      rows = [row("80", "mine"), row("81", "theirs")];
      const listed = await (await get("/new?installation_id=9")).text();
      expect(listed).toContain('aria-label="Update the name of Renamed/mine"');
      expect(listed).not.toContain('href="/Renamed/mine"');
      expect((await post({ repository: "renamed/theirs" })).status).toBe(422);
      expect(rows).toEqual([row("80", "mine"), row("81", "theirs")]);

      const renamed = await post({ repository: "renamed/mine" });
      expect([renamed.status, renamed.headers.get("location")]).toEqual([303, "/Renamed/mine"]);
      expect(renamed.headers.getSetCookie()[0]).toMatch(/^__Host-selfie-added=/);
      expect((await get("/Renamed/mine", null)).status).toBe(200);
      for (const former of ["/someone/mine", "/Someone/mine-before"]) expect((await get(`${former}/tree?a=1`, null)).headers.get("location")).toBe("/Renamed/mine/tree?a=1");
      // Giving it again only opens it.
      const before = rows;
      expect((await post({ repository: "renamed/mine" })).headers.getSetCookie()).toEqual([]);
      expect(rows).toBe(before);
      expect(await (await get("/new?installation_id=9")).text()).toContain('href="/Renamed/mine"');
    }));

  it("says the same when GitHub won't say, and adds nothing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const never = await (await post({ repository: "someone/mine" })).text();
      await withInstalled(new Error("down"), async () => {
        expect(await (await post({ repository: "someone/mine" })).text()).toBe(never);
        expect((await get("/new?installation_id=9")).status).toBe(200);
        expect(rows).toEqual([]);
      });
    } finally {
      logged.mockRestore();
    }
  });
});
