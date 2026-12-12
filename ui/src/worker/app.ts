// The whole cloud service: the sync routes for whoever pushes, the review page and its routes for
// whoever looks, and kept built Storybooks on an origin of their own. See docs/specs/cloud.md.
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { Blobs, BuiltStorybooks, initStoreSchema, ReceivingStore, RenderBatches, Sql, DerivedBlobs, type Comparison } from "selfie-store";
import { D1BindingAdapter, type D1DatabaseLike } from "selfie-store/adapters/d1-binding";
import { R2BlobStorage, type R2BucketLike } from "selfie-store/adapters/r2";
import { createReviewApi, pageHeaders, sameOrigin, sameOriginWrites } from "../server/app.ts";
import { hostedReviewSource, hostedViews, statusOfBatch, type HostedProject } from "../server/hosted.ts";
import { afterResponse, boundedBody, errorCodes } from "../server/http.ts";
import { keptStorybookRoutes, storybookHeaders } from "../server/storybook.ts";
import { createSyncApi, type SyncAccess, type SyncProject } from "../server/sync.ts";
import { sameSecret, WRITER } from "./auth.ts";
import type { OpenPullRequest } from "../shared/api.ts";
import type { GitHub } from "./github.ts";
import { localPath, type Login } from "./login.ts";
import { projectNamed } from "./projects.ts";
import { signInPage } from "./sign-in-page.ts";

export interface CloudProject {
  /** The repository's numeric ID. */
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  /** What the repository was called before, each answered with a redirect to its name now. */
  readonly formerNames?: readonly string[];
  readonly defaultBranch: string;
  readonly db: D1DatabaseLike;
  /** What CI uploads to this project with, and to no other, which can't approve anything. With none, nothing uploads here. */
  readonly uploadToken: string | undefined;
}

export interface CloudConfig {
  readonly projects: readonly CloudProject[];
  readonly bucket: R2BucketLike;
  readonly reviewOrigin: string;
  readonly storybookOrigin: string;
  /** Where this service used to be, each answered with a permanent redirect to `reviewOrigin`, method and all. */
  readonly formerOrigins?: readonly string[];
  /** Signing in through GitHub, which only the writer can do. */
  readonly login: Login;
  /** What the writer's own `selfie push` and `selfie approve` sync with, as a bearer token. */
  readonly writerToken: string;
  readonly github: GitHub;
  /** The built client's files. */
  readonly assets: { fetch(request: Request): Promise<Response> };
  readonly now?: () => number;
}

/** How many later commits a decision says the status of again, besides its own. See docs/specs/cloud.md -> Commit status. */
const MAX_STATUSES_REACHING = 50;
/** How many times one publish posts a commit's status, while it keeps reading differently from what it just posted. */
const MAX_STATUS_POSTS = 3;
/** How long a project's open pull requests are kept, and how long GitHub refusing to say is. */
const PULL_REQUESTS_KEPT_MS = 60 * 1000;
const PULL_REQUESTS_REFUSED_MS = 15 * 1000;

export function createCloudApp(config: CloudConfig): Hono {
  const { github, projects, bucket, login, writerToken, reviewOrigin, storybookOrigin } = config;
  const now = config.now ?? Date.now;
  const storybookSite = new URL(storybookOrigin).origin;

  /** Each project's store, kept for a Worker's life, along with what it holds on to of kept built Storybooks. */
  const open = (project: CloudProject) => {
    const sql = new Sql(new D1BindingAdapter(project.db));
    const blob = new Blobs(new R2BlobStorage({ bucket, project: project.id }));
    // Kept for a while, so each look at the page doesn't ask GitHub. Only an answer is, and never the asking, since a
    // request waiting on another's would wait forever if that one were canceled. Whoever looks meanwhile asks too.
    let pulls: { readonly open: readonly OpenPullRequest[] | null; readonly until: number } | null = null;
    const pullRequests = async () => {
      if (pulls !== null && pulls.until > now()) return pulls.open;
      try {
        const open = await github.openPullRequests(project);
        pulls = { open, until: now() + PULL_REQUESTS_KEPT_MS };
        return open;
      } catch (error) {
        console.error(error);
        // Not as long as an answer, so GitHub coming back is seen soon.
        pulls = { open: null, until: now() + PULL_REQUESTS_REFUSED_MS };
        return null;
      }
    };
    const hosted: HostedProject = {
      batches: new RenderBatches({ sql }),
      storybooks: new BuiltStorybooks({ sql, blob }),
      store: new ReceivingStore({ sql, blob }),
      derived: new DerivedBlobs(blob),
      name: project.name,
      defaultBranch: project.defaultBranch,
      storybookBase: `${storybookOrigin}/${project.id}`,
      pullRequests,
    };
    // Whether it's done, and never the setting up itself, since a request waiting on another's would
    // wait forever if that one were canceled. Two first requests may both set it up, which is harmless.
    let schemaReady = false;
    return {
      project,
      hosted,
      views: hostedViews(hosted),
      /** Sets up its database until that's worked once. */
      ready: async () => {
        if (schemaReady) return;
        await initStoreSchema(sql);
        schemaReady = true;
      },
    };
  };
  type Opened = ReturnType<typeof open>;
  const opened = projects.map(open);
  const byId = (id: string | undefined) => opened.find(({ project }) => project.id === id);
  // Whatever their capitals, as GitHub finds a repository, and as `selfie push` asks, with its origin's in lowercase.
  const byName = (owner: string | undefined, name: string | undefined) => {
    const project = projectNamed(projects, owner, name);
    return project && byId(project.id);
  };

  /**
   * Says what a commit reads as where people look, then reads it again, and says it again if it reads differently. GitHub
   * keeps whichever status reaches it last, and one read before a decision can reach it after one read since, so
   * whoever posted last has to see that it still holds. A person's decision stands whether or not GitHub hears of it.
   */
  const publish = async ({ project, hosted }: Opened, gitSha: string, environment: string, known?: Comparison) => {
    try {
      let posted: string | null = null;
      for (let posts = 0; posts < MAX_STATUS_POSTS; posts++) {
        const atCommit = await hosted.batches.batchesAt(gitSha, environment);
        // One of every story first, since a filtered batch says nothing of the stories it left out.
        const finished = atCommit.filter(({ status }) => status !== "recording");
        const newest = finished.find(({ storyFilter }) => storyFilter === null) ?? finished[0];
        if (newest === undefined) return;
        // What a decision already read is only ever the first reading, never the one that checks a post.
        const status = await statusOfBatch(hosted, newest, atCommit, posted === null ? known : undefined);
        const url = `${reviewOrigin}/${project.owner}/${project.name}/batches/${newest.id}`;
        const reads = JSON.stringify([status, url]);
        if (reads === posted) return;
        await github.postStatus(project, gitSha, status, url);
        posted = reads;
      }
    } catch (error) {
      console.error(error);
    }
  };

  /**
   * After a decision, says again what its commit reads as, then each later commit with a batch here whose history
   * reaches it, newest first, since what they're compared with may have changed too. Up to a bound, after answering.
   */
  const publishDecided = async (found: Opened, commits: readonly string[], environment: string, comparison?: Comparison) => {
    if (comparison !== undefined) await publish(found, comparison.batch.gitSha, environment, comparison);
    const reaching = await found.hosted.batches.batchesAffected(commits, environment, MAX_STATUSES_REACHING, comparison?.batch.gitSha).catch((error: unknown) => {
      console.error(error);
      return [];
    });
    for (const later of reaching) await publish(found, later.gitSha, environment);
  };

  const accessOf = async ({ uploadToken }: CloudProject, token: string | null): Promise<SyncAccess> => {
    if (token !== null && (await sameSecret(token, writerToken))) return { view: true, upload: true, decider: WRITER };
    if (token !== null && uploadToken && (await sameSecret(token, uploadToken))) return { view: true, upload: true, decider: null };
    // Every project here is public.
    return { view: true, upload: false, decider: null };
  };

  // A built Storybook is the code of whatever branch was built, so it never shares an origin with what can approve.
  const storybooks = new Hono();
  storybooks.use(storybookHeaders(() => [reviewOrigin]));
  storybooks.route("/:project", keptStorybookRoutes((build, file, context) => byId(context.req.param("project"))?.hosted.storybooks.readGzippedFile(build, file) ?? Promise.resolve(null)));
  storybooks.all("*", (context) => context.text("Not found.", 404));

  const reviewSite = new URL(reviewOrigin).origin;
  const formerSites = new Set((config.formerOrigins ?? []).map((origin) => new URL(origin).origin));
  const app = new Hono();
  // First, so it sees every answer, from every origin.
  app.use("*", errorCodes);
  // Without Hono's own logging, since `errorCodes` logs it under the code the person sees.
  app.onError((error, context) => (error instanceof HTTPException ? error.getResponse() : context.text("Something went wrong in the Selfie server.", 500)));
  app.use("*", async (context, next) => {
    const url = new URL(context.req.url);
    if (url.origin === storybookSite) return storybooks.fetch(context.req.raw);
    // 308, so a link to an old origin still lands. It can't carry a `selfie push`, since fetch drops the token on the way.
    if (formerSites.has(url.origin)) return context.redirect(`${reviewOrigin}${url.pathname}${url.search}`, 308);
    // Any other name for this Worker, such as its workers.dev one, is never an alias for the review origin.
    if (url.origin !== reviewSite) return context.text("Unknown origin.", 421);
    return next();
  });

  app.get("/", (context) => context.redirect(`/${projects[0]!.owner}/${projects[0]!.name}`));

  const signInPolicy = async (context: Context, next: () => Promise<void>) => {
    await next();
    // On the answer itself, since `login` makes its own, which a header set ahead of it wouldn't reach. `form-action`
    // governs where the sign-in page's one form posts, and every redirect that follows until a page is answered, so
    // each of those is to this site or to GitHub.
    context.res.headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; frame-ancestors 'none'; base-uri 'none'");
  };
  app.get("/sign-in", signInPolicy, (context) => {
    const failed = context.req.query("failed");
    // Only a code the callback could have made, since anyone can link here with anything after `failed=`.
    const code = failed !== undefined && /^[0-9A-Z]{8}$/.test(failed) ? failed : null;
    return context.html(signInPage(localPath(context.req.query("next"), reviewOrigin), failed !== undefined, code), failed !== undefined ? 401 : 200);
  });
  app.post("/sign-in", signInPolicy, sameOrigin(() => reviewOrigin), async (context) => {
    // Its one field is a path on this site, so a larger form is no sign-in, and is read no further.
    const form = await boundedBody(context, 16 * 1024, () => new HTTPException(413, { message: "A sign-in form is never this large." }));
    return login.begin(context.req.raw, localPath(new URLSearchParams(new TextDecoder().decode(form)).get("next"), reviewOrigin));
  });
  // GitHub's redirect back is the one route of the auth adapter that anything outside the Worker reaches.
  app.get("/api/auth/callback/github", (context) => login.callback(context.req.raw));
  app.get("/signed-in", signInPolicy, (context) => login.landed(context.req.raw));
  app.post("/sign-out", sameOrigin(() => reviewOrigin), (context) => login.signOut(context.req.raw));

  app.route(
    "/api",
    createSyncApi({
      now,
      async open(id, token) {
        const found = byId(id);
        if (found === undefined) return null;
        await found.ready();
        const { batches, store, storybooks: kept, derived } = found.hosted;
        return {
          access: await accessOf(found.project, token),
          defaultBranch: found.project.defaultBranch,
          batches,
          store,
          storybooks: kept,
          derived,
          hasCommit: (sha) => github.hasCommit(found.project, sha),
          commitChanged: (gitSha, environment) => publish(found, gitSha, environment),
          decisionsChanged: (commits, environment) => publishDecided(found, commits, environment),
        } satisfies SyncProject;
      },
      findProject: async (owner, name) => byName(owner, name)?.project.id ?? null,
    }),
  );

  app.get("/assets/*", (context) => config.assets.fetch(context.req.raw));

  const knownProject = async (context: Context, next: () => Promise<void>) => {
    const { owner, repo } = context.req.param() as { owner: string; repo: string };
    const found = byName(owner, repo);
    if (found === undefined) return context.text("No such project.", 404);
    // Everything past here, and every link the client makes, has the one spelling the project is listed under.
    // The path's own first two segments are compared, since the params are read without the escapes the path may spell them with.
    const url = new URL(context.req.url);
    const asked = /^\/[^/]*\/[^/]*/.exec(url.pathname)![0];
    const listed = `/${found.project.owner}/${found.project.name}`;
    if (asked !== listed) return context.redirect(`${listed}${url.pathname.slice(asked.length)}${url.search}`, 308);
    return next();
  };
  const reviewHeaders = pageHeaders(storybookOrigin);

  app.use("/:owner/:repo/api/*", knownProject, reviewHeaders, sameOriginWrites(() => reviewOrigin));
  app.route(
    "/:owner/:repo/api",
    createReviewApi(async (context) => {
      const found = byName(context.req.param("owner"), context.req.param("repo"))!;
      await found.ready();
      return hostedReviewSource(found.hosted, found.views, {
        actor: () => login.writerOf(context.req.raw),
        decided: (comparison) => afterResponse(context, publishDecided(found, [comparison.batch.gitSha], comparison.batch.environment, comparison)),
      });
    }),
  );

  // The client routes for itself, so any other page of a project is its one document, told where it is.
  const servePage = async (context: Context) => {
    const { owner, repo } = context.req.param() as { owner: string; repo: string };
    const page = await config.assets.fetch(new Request(new URL("/", context.req.url)));
    if (!page.ok) throw new Error(`The client's document answered ${page.status}`);
    context.header("Cache-Control", "no-store");
    return context.html((await page.text()).replace("<head>", `<head><meta name="selfie-base" content="/${owner}/${repo}">`));
  };
  app.get("/:owner/:repo", knownProject, reviewHeaders, servePage);
  app.get("/:owner/:repo/*", knownProject, reviewHeaders, servePage);

  app.all("*", (context) => context.text("Not found.", 404));
  return app;
}
