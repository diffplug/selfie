// The whole cloud service: the sync routes for whoever pushes, the review page and its routes for
// whoever looks, and kept built Storybooks on an origin of their own. See docs/specs/cloud.md.
import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { Blobs, BuiltStorybooks, initStoreSchema, ReceivingStore, RenderBatches, Sql, DerivedBlobs, Usage, type Comparison, type SqlAdapter } from "selfie-store";
import { DurableObjectAdapter } from "selfie-store/adapters/durable-object";
import { R2BlobStorage, type R2BucketLike } from "selfie-store/adapters/r2";
import { createReviewApi, pageHeaders, sameOrigin, sameOriginWrites } from "../server/app.ts";
import { hostedReviewSource, hostedViews, statusOfBatch, type HostedProject, type Viewer } from "../server/hosted.ts";
import { afterResponse, boundedBody, boundedJson, errorCodes, errorId, failure, logError, loggedPath, noStoreByDefault } from "../server/http.ts";
import { keptStorybookRoutes, storybookHeaders } from "../server/storybook.ts";
import { createSyncApi, type SyncAccess, type SyncProject, type UploadLimits } from "../server/sync.ts";
import { accountDeletedPage, accountPage } from "./account-page.ts";
import type { ActionsTokens, JobRepository } from "./actions-tokens.ts";
import { sameSecret, WRITER } from "./auth.ts";
import { keptStorybookPath, type OpenPullRequest } from "../shared/api.ts";
import { deletedPage, deletePage, notAdminPage } from "./delete-page.ts";
import type { Deletions } from "./deletions.ts";
import type { GitHub, PersonAccess, Repository } from "./github.ts";
import { holding, type Held } from "./held.ts";
import { LIMITS, whyFull, whyPaused, type Limits } from "./limits.ts";
import { limitsPage } from "./limits-page.ts";
import { localPath, type Login } from "./login.ts";
import { passes } from "./passes.ts";
import { newestNamed, projectNamed, type HostedListing } from "./projects.ts";
import type { LastCopies, Registry } from "./registry.ts";
import { rewind, REWIND_MS, type RewindableObject } from "./rewind.ts";
import { arrivingPage, noProjectPage, signInPage } from "./sign-in-page.ts";
import { addingPage, invitationPage, type AddingProblem, type AddingView } from "./sign-up-page.ts";
import type { SignUps } from "./sign-ups.ts";
import { everyStorybookOrigin, isStorybookOrigin, storybookOriginOf } from "./storybook-origins.ts";

export interface CloudProject {
  /** The repository's numeric ID. */
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  /** What the repository was called before, as a name under the same owner or `owner/name`, each answered with a redirect to its name now. */
  readonly formerNames?: readonly string[];
  readonly defaultBranch: string;
  /** It's private whatever GitHub says, which is never asked whether it is. */
  readonly listedPrivate?: boolean;
  /** Its own database. */
  readonly sql: SqlAdapter;
  /** What CI may upload to this project with, and to no other, besides a GitHub Actions token. It can't approve anything. */
  readonly uploadToken: string | undefined;
  /** What it may record and store. Left out for one written down with the Worker, which is the operator's own and has none. */
  readonly limits?: Limits;
  readonly uploadsPaused?: boolean;
}

export interface CloudConfig {
  /** Those written down with the Worker. */
  readonly projects: readonly CloudProject[];
  /** Those added since. */
  readonly registry: Registry;
  /** Who may add one, adding it, renaming it, and forgetting who they are. */
  readonly signUps: SignUps;
  /** Asking for one to be deleted. `eraseDue` does the rest. */
  readonly deletions: Pick<Deletions, "ask" | "isAsked" | "isLate">;
  /** The object that is a registered project's own database, by its repository's ID. Asking anything of it makes it. */
  readonly registeredObject: (id: string) => RewindableObject;
  /** How the latest night's copies went. */
  readonly lastCopies: () => Promise<LastCopies | null>;
  readonly bucket: R2BucketLike;
  readonly reviewOrigin: string;
  /** The site each kept built Storybook has an origin of its own under, and which serves none itself. */
  readonly storybookSite: string;
  /** Where this service used to be, each answered with a permanent redirect to `reviewOrigin`, method and all. */
  readonly formerOrigins?: readonly string[];
  /** Signing in through GitHub, which says who someone is, and never what they may do. */
  readonly login: Login;
  /** What the operator's own `selfie push` and `selfie approve` sync with, as a bearer token, in the projects written down with the Worker and no other. */
  readonly writerToken: string;
  /** What the operator takes a project's database back with, as a bearer token, and which does nothing else. */
  readonly operatorToken: string | undefined;
  /** Whose job a GitHub Actions token is, which uploads to its own repository's project. */
  readonly actions: ActionsTokens;
  /** What signs the links to a private project's built Storybooks. */
  readonly passSecret: string;
  readonly github: GitHub;
  /** The built client's files. */
  readonly assets: { fetch(request: Request): Promise<Response> };
  readonly now?: () => number;
  /** `REFUSAL_MS`, but for a test that's refused hundreds of times. */
  readonly refusalMs?: { readonly anyone: number; readonly session: number };
}

/** How old the latest night's copies can be, and how long what a health check says is kept, since anyone can ask. */
const COPIES_MS = 26 * 60 * 60 * 1000;
const HEALTH_KEPT_MS = 60 * 1000;

/** How many later commits a decision says the status of again, besides its own. See docs/specs/cloud.md -> Commit status. */
const MAX_STATUSES_REACHING = 50;
/** How many times one publish posts a commit's status, while it keeps reading differently from what it just posted. */
const MAX_STATUS_POSTS = 3;
/** How long a project's open pull requests are kept, and how long GitHub refusing to say is. */
const PULL_REQUESTS_KEPT_MS = 60 * 1000;
const PULL_REQUESTS_REFUSED_MS = 15 * 1000;
/** How many people's access to one project a Worker holds, so that strangers signing in can't fill its memory. */
const MAX_PEOPLE_HELD = 1000;
/** A link to a private built Storybook lasts one to two of these, and stays the same within one, so a page that asks again doesn't reload its frames. */
const STORYBOOK_PASS_MS = 60 * 60 * 1000;
/**
 * How long after it's asked whether someone may see a project they're refused, whether or not there is one, so that
 * how long that took says nothing. Whoever isn't known by then to be let in is refused. Longer for someone with a
 * session, since the auth adapter and GitHub are asked about them too.
 */
const REFUSAL_MS = { anyone: 3000, session: 6000 } as const;
/** How long after someone adds, renames, or deletes a project their browser has the registry read again wherever it lands, which is longer than any Worker uses an old list for. */
const CHANGED_MS = 2 * 60 * 1000;
/** How long after GitHub says what a job's repository is called it isn't asked again, since every request of a push has the same token. */
const NAME_ASKED_MS = 10 * 1000;
/** Says on a request's context whether it was let in because the project is public, and not for who sent it. */
const SEEN_AS_PUBLIC = "seenAsPublic";
/** The project a request was let into, on its context, so that nothing past there looks it up again. */
const FOUND = "found";

/** For the pages this Worker writes itself, which load nothing. `form-action` allows what signing in posts to and is sent on to. */
const SIGN_IN_POLICY = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; frame-ancestors 'none'; base-uri 'none'";

export function createCloudApp(config: CloudConfig): Hono {
  const { github, projects, bucket, login, writerToken, reviewOrigin, storybookSite } = config;
  const storybookPasses = passes(config.passSecret, "storybook");
  /** What a pass opens: one built Storybook of one project. */
  const storybookSubject = (project: string | undefined, build: string | undefined) => `${project}/${build}`;
  const now = config.now ?? Date.now;
  const refusalMs = config.refusalMs ?? REFUSAL_MS;
  /** What `asked` answers, at once if it lets someone in, or null exactly `ms` from now if it doesn't, or can't say by then. */
  const orRefused = async <T>(ms: number, asked: Promise<T | null>): Promise<T | null> => {
    let timer: ReturnType<typeof setTimeout>;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
    });
    try {
      return (await Promise.race([asked, late])) ?? (await late);
    } finally {
      clearTimeout(timer!);
    }
  };

  /** Each project's store, kept for a Worker's life, along with what it holds on to of kept built Storybooks. */
  const open = (project: CloudProject) => {
    const sql = new Sql(project.sql);
    const blob = new Blobs(new R2BlobStorage({ bucket, project: project.id }));
    /** What it may upload, and what counts it, if it has limits. */
    const limited = project.limits && { limits: project.limits, pausedByOperator: project.uploadsPaused ?? false, usage: new Usage({ sql, now }) };
    const usage = limited?.usage;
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
    const visibility = holding(() => github.isPublic(project), now);
    /** Whether anyone may see it. Not known to be public counts as private, so GitHub being down for long hides everything. */
    const isPublic = async (): Promise<boolean> => !project.listedPrivate && ((await visibility())?.value ?? false);
    const people = new Map<string, () => Promise<Held<PersonAccess | null> | null>>();
    /** What GitHub lets an account do here, or null if that isn't known. */
    const accessOfPerson = (accountId: string): Promise<Held<PersonAccess | null> | null> => {
      const known = people.get(accountId);
      if (known !== undefined) return known();
      if (people.size >= MAX_PEOPLE_HELD) people.delete(people.keys().next().value!);
      const ask = holding(() => github.accessOf(project, accountId), now);
      people.set(accountId, ask);
      return ask();
    };
    const publicStorybookUrl = async (build: string) => `${await storybookOriginOf(storybookSite, project.id, build)}/${project.id}${keptStorybookPath(build)}`;
    const passedStorybookUrl = async (build: string) => {
      const until = (Math.floor(now() / STORYBOOK_PASS_MS) + 2) * STORYBOOK_PASS_MS;
      return `${await storybookOriginOf(storybookSite, project.id, build)}/${project.id}/${await storybookPasses.issue(storybookSubject(project.id, build), until)}${keptStorybookPath(build)}`;
    };
    const hosted: Omit<HostedProject, "storybookUrl"> = {
      batches: new RenderBatches({ sql, usage }),
      storybooks: new BuiltStorybooks({ sql, blob, usage }),
      store: new ReceivingStore({ sql, blob, usage }),
      derived: new DerivedBlobs(blob, usage),
      name: project.name,
      defaultBranch: project.defaultBranch,
      pullRequests,
    };
    const seenBy = (storybookUrl: HostedProject["storybookUrl"]) => {
      const seen: HostedProject = { ...hosted, storybookUrl };
      return { hosted: seen, views: hostedViews(seen) };
    };
    // Whether it's done, and never the setting up itself, since a request waiting on another's would
    // wait forever if that one were canceled. Two first requests may both set it up, which is harmless.
    let schemaReady = false;
    return {
      project,
      isPublic,
      accessOfPerson,
      hosted,
      limited,
      /**
       * What its pages read, by why they were let in. A pass goes only to someone who may see it whoever else may, so a
       * project made private in the middle of a stranger's request gives them a link that no longer opens.
       */
      asPublic: seenBy(publicStorybookUrl),
      asPrivate: seenBy(passedStorybookUrl),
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
  /** Each registered project's store, with what the registry said of it when it was opened. */
  let registered: ReadonlyMap<string, { readonly listed: string; readonly found: Opened }> = new Map();
  const openRegistered = async (since?: number): Promise<readonly Opened[]> => {
    const next = new Map<string, { readonly listed: string; readonly found: Opened }>();
    for (const listing of await config.registry.list(since)) {
      // One written down with the Worker is that one, wherever else it's listed.
      if (projects.some(({ id }) => id === listing.id)) continue;
      const listed = JSON.stringify(listing);
      const before = registered.get(listing.id);
      // Opened again only if it's changed, such as by a rename, since it holds on to what GitHub said of it.
      next.set(listing.id, before?.listed === listed ? before : { listed, found: open({ ...listing, limits: { ...LIMITS, ...listing.limits }, sql: new DurableObjectAdapter(() => config.registeredObject(listing.id)), uploadToken: undefined }) });
    }
    registered = next;
    return [...next.values()].map(({ found }) => found);
  };
  /**
   * The project `among` picks from a list. The registry is read for every one but those named in the Worker's code,
   * so that if it can't be, a project listed as private fails as one that doesn't exist does. One that `first` picks
   * from the registry comes before one listed as private.
   */
  const find = async (among: (listed: readonly CloudProject[]) => CloudProject | undefined, since?: number, first: typeof among = () => undefined): Promise<Opened | undefined> => {
    const here = among(projects);
    const written = opened.find(({ project }) => project === here);
    if (written !== undefined && !written.project.listedPrivate) return written;
    const others = await openRegistered(since);
    const registeredProjects = others.map(({ project }) => project);
    const there = first(registeredProjects) ?? (written === undefined ? among(registeredProjects) : undefined);
    return others.find(({ project }) => project === there) ?? written;
  };
  const byId = (id: string | undefined, since?: number) => find((listed) => listed.find((project) => project.id === id), since);
  // Whatever their capitals, as GitHub finds a repository, and as `selfie push` asks, with its origin's in lowercase.
  const byName = (owner: string | undefined, name: string | undefined, since?: number) => find((listed) => projectNamed(listed, owner, name), since, (listed) => newestNamed(listed, owner, name));

  /**
   * Says what a commit reads as where people look, then reads it again, and says it again if it reads differently. GitHub
   * keeps whichever status reaches it last, and one read before a decision can reach it after one read since, so
   * whoever posted last has to see that it still holds. A person's decision stands whether or not GitHub hears of it.
   */
  const publish = async ({ project, hosted }: Opened, gitSha: string, environment: string, known?: Comparison) => {
    try {
      let posted: string | null = null;
      for (let posts = 0; posts < MAX_STATUS_POSTS; posts++) {
        const atCommit = await hosted.batches.batchesOfKindAt(gitSha, environment);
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

  /** What a project may still upload, or undefined if it has no limits. */
  const uploadLimitsOf = ({ project, limited, hosted }: Opened): UploadLimits | undefined => {
    if (limited === undefined) return undefined;
    const { limits, pausedByOperator, usage } = limited;
    return {
      fileBytes: limits.fileBytes,
      whyPaused: async () => whyPaused(await usage.read(), limits, pausedByOperator, now()),
      whyFull: async () => whyFull(await usage.read(), limits, now()),
      // Red, and never nothing. The push that was refused fails too, so its job is red even if GitHub doesn't take this.
      refused: async (gitSha, environment, why) => {
        try {
          // One that every story of was checked keeps what that said, as when its job is run again.
          if ((await hosted.batches.batchesOfKindAt(gitSha, environment)).some(({ status, storyFilter }) => status !== "recording" && storyFilter === null)) return;
          await github.postStatus(project, gitSha, { state: "error", description: why }, `${reviewOrigin}/${project.owner}/${project.name}/limits`);
        } catch (error) {
          console.error(error);
        }
      },
    };
  };

  /**
   * Whose job a token is, if it's a GitHub Actions one. Asked before any project is looked for, so that it takes as long,
   * and fails the same way, whether or not there is one.
   */
  const jobOf = async (token: string | null) => (token === null ? null : config.actions.repositoryOf(token));

  /** Whether the Worker's own code keeps this name, a former one included, for another repository. */
  const isKept = ({ id, owner, name }: Repository) => {
    const written = projectNamed(projects, owner, name);
    return written !== undefined && written.listedPrivate !== true && written.id !== id;
  };
  /** Whether a repository's project is found under its name, and listed just as it's spelled. */
  const answersTo = async ({ id, owner, name }: Repository) => {
    const project = (await byName(owner, name))?.project;
    return project?.id === id && project.owner === owner && project.name === name;
  };
  /** Whether a repository has a project that doesn't answer to its name, and can: one written down with the Worker changes only by a release. */
  const isRenamed = async (repository: Repository, since?: number) =>
    !projects.some(({ id }) => id === repository.id) && (await byId(repository.id, since)) !== undefined && !(await answersTo(repository));
  /** Has a registered project answer to what GitHub says its repository is called now. */
  const rename = async (repository: Repository) => {
    const at = now();
    await config.signUps.rename(repository);
    await byId(repository.id, at);
  };
  /** When each repository's name was last asked for, for those that are registered. */
  const nameAsked = new Map<string, number>();
  /**
   * Has a job's project answer to what its repository is called now, if it was renamed or transferred, and says whether
   * the registry has been read again. The token only says there may be a new name, and GitHub what it is. Never throws,
   * since a job whose project can't follow is answered as it would have been.
   */
  const follow = async (job: JobRepository | null): Promise<boolean> => {
    if (job === null || job.named === null) return false;
    const { id } = job;
    const said = { id, ...job.named };
    try {
      if (isKept(said) || !(await isRenamed(said))) return false;
      if (now() - (nameAsked.get(id) ?? -Infinity) < NAME_ASKED_MS) return false;
      // Another Worker may have followed it since this one read the list.
      if (!(await isRenamed(said, now()))) return true;
      const current = await github.namedNow(said);
      nameAsked.set(id, now());
      // A token from just before the rename says the old name, which is no reason to write the new one again.
      if (current !== null && !isKept(current) && (await isRenamed(current))) await rename(current);
    } catch (error) {
      console.error(`Whether project ${id} was renamed isn't known:`, error);
    }
    return true;
  };

  const accessOf = async ({ project, isPublic }: Opened, token: string | null, job: JobRepository | null): Promise<SyncAccess> => {
    const { id, uploadToken } = project;
    // Never in one that was added since, which may be someone else's.
    if (token !== null && projects.includes(project) && (await sameSecret(token, writerToken))) return { view: true, upload: true, decider: WRITER };
    if (token !== null && uploadToken && (await sameSecret(token, uploadToken))) return { view: true, upload: true, decider: null };
    if (job?.id === id) return { view: true, upload: true, decider: null };
    return { view: await isPublic(), upload: false, decider: null };
  };

  /** What a token may do in the project `find` finds, if it may see it. */
  const seenWith = async (find: () => Promise<Opened | undefined>, token: string | null, job: JobRepository | null) => {
    const before = await find();
    return orRefused(refusalMs.anyone, (async () => {
      // In the time a refusal takes, so that what GitHub was asked shows in nothing.
      const found = (await follow(job)) ? await find() : before;
      const access = found === undefined ? null : await accessOf(found, token, job);
      return found !== undefined && access?.view ? { found, access } : null;
    })());
  };

  // A built Storybook is the code of whatever branch was built, so it never shares an origin with what can approve,
  // nor with any other build, whose link and storage its code could then read.
  const storybooks = new Hono();
  storybooks.use(storybookHeaders(() => [reviewOrigin], { sandboxed: true }), noStoreByDefault);
  // From no project, public ones included: it would go on running in a browser after the link that opened it ran out.
  storybooks.use(async (context, next) =>
    context.req.header("service-worker") !== undefined || context.req.header("sec-fetch-dest") === "serviceworker" ? context.text("A hosted Storybook can't register a service worker.", 403) : next(),
  );
  const readStorybook = async (project: string | undefined, build: string, file: string) => (await (await byId(project))?.hosted.storybooks.readGzippedFile(build, file)) ?? null;
  /** Whether a build was asked for at its own origin. At any other, what's asked for isn't there. */
  const atItsOrigin = async (context: Context, project: string, build: string) => new URL(context.req.url).origin === (await storybookOriginOf(storybookSite, project, build));
  storybooks.route("/:project", keptStorybookRoutes(async (build, file, context) => {
    const project = context.req.param("project")!;
    if (!(await atItsOrigin(context, project, build))) return null;
    const found = await byId(project);
    const seen = await orRefused(refusalMs.anyone, (async () => ((await found?.isPublic()) ? true : null))());
    return seen ? readStorybook(project, build, file) : null;
  }));
  // A private project's, whose link carries a pass, since no session cookie reaches this origin. In the path, so that
  // every file the Storybook loads, all by relative URLs, carries it too.
  storybooks.use(`/:project/:pass${keptStorybookPath(":build")}*`, async (context, next) => {
    const { project, pass, build } = context.req.param() as Record<"project" | "pass" | "build", string>;
    if (!(await atItsOrigin(context, project, build))) return context.text("Not found.", 404);
    const checked = await storybookPasses.check(pass, storybookSubject(project, build), now());
    if (checked === "expired") return context.text("This link has run out. Reload the review page it came from.", 410);
    if (checked === "invalid") return context.text("Not found.", 404);
    return next();
  });
  storybooks.route("/:project/:pass", keptStorybookRoutes((build, file, context) => readStorybook(context.req.param("project"), build, file)));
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
    if (isStorybookOrigin(url, storybookSite)) return storybooks.fetch(context.req.raw);
    // Where they all were once, and are no more, so nothing shares it.
    if (url.origin === new URL(storybookSite).origin) return context.text("Not found.", 404);
    // 308, so a link to an old origin still lands. It can't carry a `selfie push`, since fetch drops the token on the way.
    if (formerSites.has(url.origin)) return context.redirect(`${reviewOrigin}${url.pathname}${url.search}`, 308);
    // Any other name for this Worker, such as its workers.dev one, is never an alias for the review origin.
    if (url.origin !== reviewSite) return context.text("Unknown origin.", 421);
    return next();
  });

  const signInPolicy = async (context: Context, next: () => Promise<void>) => {
    await next();
    // On the answer itself, since `login` makes its own, which a header set ahead of it wouldn't reach. `form-action`
    // governs where the sign-in page's one form posts, and every redirect that follows until a page is answered, so
    // each of those is to this site or to GitHub.
    context.res.headers.set("Content-Security-Policy", SIGN_IN_POLICY);
  };
  /**
   * Answers a request another site sent, of any method, with one page, the same whatever was asked for, that opens the
   * address again from here, before anything is looked up. A browser says where a request is from, and one too old to is
   * let on.
   */
  const arriving = async (context: Context, next: () => Promise<void>) => {
    const from = context.req.header("sec-fetch-site");
    if (from !== "cross-site" && from !== "same-site") return next();
    context.header("Cross-Origin-Opener-Policy", "same-origin");
    const { pathname, search } = new URL(context.req.url);
    return context.html(arrivingPage(localPath(`${pathname}${search}`, reviewOrigin)));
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
  const secure = reviewSite.startsWith("https:");
  const addedCookie = secure ? "__Host-selfie-added" : "selfie-added";
  const addedPasses = passes(config.passSecret, "added");
  /** When this browser last added, renamed, or deleted a project, if it's just now, so that a Worker whose list is from before then reads it again, whatever is asked for. */
  const changedAt = async (context: Context): Promise<number | undefined> => {
    const pass = getCookie(context, addedCookie);
    return pass !== undefined && (await addedPasses.check(pass, "", now())) === "good" ? Number(pass.split("-")[0]) - CHANGED_MS : undefined;
  };
  /** Says so to this browser. The cookie has the name it had when only adding one set it. */
  const setChanged = async (context: Context, at: number) => {
    const pass = await addedPasses.issue("", at + CHANGED_MS);
    context.header("Set-Cookie", `${addedCookie}=${pass}; Path=/; Max-Age=${CHANGED_MS / 1000}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
  };
  /** Those of a place on GitHub that someone may add, or null, at the same moment whatever the reason, which would say what's there. */
  const addable = (where: Parameters<GitHub["administered"]>[0], account: string) =>
    orRefused(refusalMs.session, (async () => {
      try {
        // The Worker's own code keeps its projects' names, former ones included, so another repository can't have one.
        const found = (await github.administered(where, account)).filter((repository) => !isKept(repository));
        return found.length > 0 ? found : null;
      } catch (error) {
        console.error(error);
        return null;
      }
    })());
  const addingView = (context: Context, view: Partial<AddingView> & { readonly problem: AddingProblem | null }) =>
    context.html(addingPage({ repositories: [], given: "", ...view }), view.problem === null || view.problem === "none-there" ? 200 : 422);
  app.get("/new", signInPolicy, noStoreByDefault, arriving, async (context) => {
    const account = await login.accountOf(context.req.raw);
    const { pathname, search } = new URL(context.req.url);
    if (account === null) return context.redirect(`/sign-in?next=${encodeURIComponent(localPath(`${pathname}${search}`, reviewOrigin))}`, 303);
    const standing = await config.signUps.standingOf(account);
    if (standing !== "invited") return context.html(invitationPage(standing === "asked"));
    // GitHub adds it once the App is installed. Anyone can write one, so it only says where to look for what's theirs.
    const installation = context.req.query("installation_id");
    if (installation === undefined) return addingView(context, { problem: null });
    const repositories = await addable({ installation }, account);
    if (repositories === null) return addingView(context, { problem: "none-there" });
    const since = await changedAt(context);
    const listed: AddingView["repositories"][number][] = [];
    // One at a time, so that the first reads the registry and the rest use what it read.
    for (const repository of repositories) {
      const isHosted = (await byId(repository.id, since)) !== undefined;
      listed.push({ ...repository, isHosted, isRenamed: await isRenamed(repository) });
    }
    return addingView(context, { problem: null, repositories: listed });
  });
  app.post("/new", signInPolicy, noStoreByDefault, sameOrigin(() => reviewOrigin), async (context) => {
    const form = new URLSearchParams(new TextDecoder().decode(await boundedBody(context, 16 * 1024, () => new HTTPException(413, { message: "This form is never this large." }))));
    const account = await login.accountOf(context.req.raw);
    if (account === null) return context.redirect("/sign-in?next=/new", 303);
    if ((await config.signUps.standingOf(account)) !== "invited") {
      if (form.has("ask")) await config.signUps.ask(account);
      return context.redirect("/new", 303);
    }
    const given = (form.get("repository") ?? "").trim().slice(0, 200);
    // As it's written, or as its page's address, or as Git clones it.
    const [, owner, name] = /^(?:https:\/\/github\.com\/|git@github\.com:)?([a-z\d-]{1,39})\/([\w.-]{1,100}?)(?:\.git)?\/?$/i.exec(given) ?? [];
    if (owner === undefined || name === undefined || /^\.{1,2}$/.test(name)) return addingView(context, { problem: "not-a-name", given });
    const [repository] = (await addable({ owner, name }, account)) ?? [];
    if (repository === undefined) return addingView(context, { problem: "not-yours", given });
    const itsPage = `/${repository.owner}/${repository.name}`;
    // Its own page says whether they may see it, as it says to anyone.
    if ((await byId(repository.id)) !== undefined) {
      // GitHub has just said what it's called, and that they administer it.
      if (await isRenamed(repository)) {
        const renamed = now();
        await rename(repository);
        await setChanged(context, renamed);
      }
      return context.redirect(itsPage, 303);
    }
    if (await config.deletions.isAsked(repository.id)) return addingView(context, { problem: "deleted", given });
    if (repository.isPrivate) return addingView(context, { problem: "private", given });
    const added = now();
    await config.signUps.add(repository, account);
    if ((await byId(repository.id, added)) === undefined) throw new HTTPException(503, { message: "Selfie couldn't check that your repository was added. Try again in a minute." });
    await setChanged(context, added);
    return context.redirect(itsPage, 303);
  });

  app.on(["GET", "POST"], "/account", signInPolicy, noStoreByDefault, arriving, sameOrigin(() => reviewOrigin), async (context) => {
    const account = await login.accountOf(context.req.raw);
    if (account === null) return context.redirect("/sign-in?next=/account", 303);
    if (context.req.method !== "POST") return context.html(accountPage());
    await config.signUps.forget(account);
    // Only so that this browser drops its cookies, since the session is gone by now.
    const signedOut = await login.signOut(context.req.raw).catch((error: unknown) => {
      console.error(error);
      return null;
    });
    for (const cookie of signedOut?.headers.getSetCookie() ?? []) context.header("Set-Cookie", cookie, { append: true });
    return context.html(accountDeletedPage());
  });

  // GitHub's redirect back is the one route of the auth adapter that anything outside the Worker reaches.
  app.get("/api/auth/callback/github", (context) => login.callback(context.req.raw));
  app.get("/signed-in", signInPolicy, (context) => login.landed(context.req.raw));
  app.post("/sign-out", sameOrigin(() => reviewOrigin), (context) => login.signOut(context.req.raw));

  /** For a check outside Cloudflare, which says only whether all is well, and nothing of what's hosted. */
  const health = (path: string, isWell: () => Promise<boolean>, well: string, unwell: string) => {
    let held: { readonly isWell: boolean; readonly until: number } | null = null;
    app.get(`/api/health/${path}`, noStoreByDefault, async (context) => {
      if (held === null || held.until <= now()) {
        const said = await isWell().catch((error: unknown) => {
          console.error(`Whether ${path} are well couldn't be read: ${error instanceof Error ? error.message : "unknown"}`);
          return false;
        });
        held = { isWell: said, until: now() + HEALTH_KEPT_MS };
      }
      return held.isWell ? context.text(well) : context.text(unwell, 503);
    });
  };
  health("copies", async () => {
    const last = await config.lastCopies();
    return last !== null && last.failed === 0 && last.finishedAt > now() - COPIES_MS;
  }, "Last night's copies are all there.", "Last night's copies aren't all there.");
  health("deletions", async () => !(await config.deletions.isLate()), "No deletion is late.", "A deletion is late.");

  // Without the operator's token it's no route at all, which is what the sync routes after it say.
  app.post("/api/operator/projects/:project/rewind", noStoreByDefault, async (context, next) => {
    const token = context.req.header("authorization")?.match(/^Bearer +(.+)$/i)?.[1] ?? "";
    if (!(await sameSecret(token, config.operatorToken))) return next();
    const found = await byId(context.req.param("project"));
    // The same for one listed anywhere but the registry, since this token shows nothing else of a project.
    if (found === undefined || projects.some(({ id }) => id === found.project.id)) {
      return context.json(failure("not-found", "The registry has no such project. One with a D1 database of its own is taken back with `wrangler d1 time-travel`."), 404);
    }
    const { id } = found.project;
    const body = await boundedJson(context, 4 * 1024, () => new HTTPException(413, { message: "A rewind is never this large." }));
    const { time, undo } = (body ?? {}) as { time?: unknown; undo?: unknown };
    const at = typeof time === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(time) ? Date.parse(time) : NaN;
    const to = time === undefined && typeof undo === "string" && undo !== "" ? undo : undo === undefined && at <= now() && at > now() - REWIND_MS ? at : null;
    if (to === null) return context.json(failure("bad-request", "Say when, as { time } in UTC within the last 30 days, or as { undo }, which an earlier rewind gave."), 400);
    const begun = (undone: string) => console.log(`Rewinding project ${id} to ${typeof to === "string" ? `the bookmark ${to}` : new Date(to).toISOString()}. Undo it with ${undone}`);
    const failed = (error: unknown) => {
      const code = errorId();
      logError(code, `Project ${id} didn't finish rewinding`, error);
      return code;
    };
    return context.json(await rewind(() => config.registeredObject(id), to, begun, failed));
  });

  app.route(
    "/api",
    createSyncApi({
      now,
      async open(id, token) {
        const job = await jobOf(token);
        // Before its database is touched, so failing there never tells someone it's here.
        const seen = await seenWith(() => byId(id), token, job);
        if (seen === null) return null;
        const { found, access } = seen;
        await found.ready();
        const { batches, store, storybooks: kept, derived } = found.hosted;
        return {
          access,
          defaultBranch: found.project.defaultBranch,
          batches,
          store,
          storybooks: kept,
          derived,
          limits: uploadLimitsOf(found),
          hasCommit: (sha) => github.hasCommit(found.project, sha),
          commitChanged: (gitSha, environment) => publish(found, gitSha, environment),
          decisionsChanged: (commits, environment) => publishDecided(found, commits, environment),
        } satisfies SyncProject;
      },
      async findProject(owner, name, token) {
        const job = await jobOf(token);
        return (await seenWith(() => byName(owner, name), token, job))?.found.project.id ?? null;
      },
    }),
  );

  const reviewHeaders = pageHeaders(everyStorybookOrigin(storybookSite));

  // Under the page's own policy, since a worker takes the one its script comes with, and not the page's.
  app.get("/assets/*", reviewHeaders, async (context) => {
    const file = await config.assets.fetch(context.req.raw);
    // Made anew, since the headers of an answer from elsewhere can't be set.
    return new Response(file.body, file);
  });

  /**
   * Whether whoever sent this may see the project, and a cookie to set that says so for a while, if they had to be asked
   * about. With no project, they're asked about all the same, since the auth adapter limits how often one address may ask,
   * and running out sooner for a guessed name would say there's a project there.
   */
  const viewing = async (found: Opened | undefined, request: Request): Promise<{ readonly may: boolean; readonly asPublic: boolean; readonly setCookie: string | null }> => {
    const project = found === undefined ? null : {
      id: found.project.id,
      allowed: async (accountId: string) => {
        const said = await found.accessOfPerson(accountId);
        return said === null ? null : { value: said.value?.view ?? false, until: said.until };
      },
    };
    const asked = async () => {
      if (await found?.isPublic()) return { may: true, asPublic: true, setCookie: null };
      try {
        const answer = await login.mayView(request, project);
        return answer.may ? { ...answer, asPublic: false } : null;
      } catch (error) {
        // An error would say there's something here to see.
        console.error(error);
        return null;
      }
    };
    return (await orRefused(login.hasSession(request) ? refusalMs.session : refusalMs.anyone, asked())) ?? { may: false, asPublic: false, setCookie: null };
  };

  /** Who's signed in, and whether GitHub lets them approve here. Throws if that can't be known. */
  const viewerOf = async (found: Opened, request: Request): Promise<Viewer | null> => {
    const account = await login.accountOf(request);
    if (account === null) return null;
    const access = await found.accessOfPerson(account);
    if (access === null) throw new Error(`What someone may do in ${found.project.id} isn't known`);
    return access.value === null ? null : { name: access.value.login, mayDecide: access.value.decide };
  };

  // The first of those written down with the Worker that anyone may see. Never a private one, even to someone who may
  // see it, since how long finding out took would say how many there are.
  app.get("/", reviewHeaders, noStoreByDefault, async (context) => {
    for (const { project, isPublic } of opened) if (await isPublic()) return context.redirect(`/${project.owner}/${project.name}`);
    return context.redirect("/sign-in");
  });

  /** Lets through whoever may see the project, and answers the same whether there's none or they can't, before anything else is said of it. */
  const visibleProject = (refuse: (context: Context) => Response | Promise<Response>) => async (context: Context, next: () => Promise<void>) => {
    const { owner, repo } = context.req.param() as { owner: string; repo: string };
    const found = await byName(owner, repo, await changedAt(context));
    const { may, asPublic, setCookie } = await viewing(found, context.req.raw);
    if (found === undefined || !may) return refuse(context);
    context.set(SEEN_AS_PUBLIC, asPublic);
    context.set(FOUND, found);
    // Everything past here, and every link the client makes, has the one spelling the project is listed under.
    // The path's own first two segments are compared, since the params are read without the escapes the path may spell them with.
    const url = new URL(context.req.url);
    const asked = /^\/[^/]*\/[^/]*/.exec(url.pathname)![0];
    const listed = `/${found.project.owner}/${found.project.name}`;
    if (asked !== listed) return context.redirect(`${listed}${url.pathname.slice(asked.length)}${url.search}`, 308);
    await next();
    if (setCookie !== null) context.res.headers.append("set-cookie", setCookie);
  };
  const visibleToApi = visibleProject((context) => context.text("No such project.", 404));
  // With somewhere to sign in, since a commit's status links here, and whoever follows it may not be signed in yet.
  const visibleToPage = visibleProject((context) => {
    const { pathname, search } = new URL(context.req.url);
    const code = errorId();
    logError(code, `404 for ${context.req.method} ${loggedPath(pathname)}, no such project, or not for them to see`);
    return context.html(noProjectPage(localPath(`${pathname}${search}`, reviewOrigin), code), 404);
  });

  // Before the headers of a project's other pages, which let no form post. The same are on every answer, whether or not there's a project.
  app.on(["GET", "POST"], "/:owner/:repo/delete", signInPolicy, reviewHeaders, noStoreByDefault, arriving, sameOrigin(() => reviewOrigin), visibleToPage, async (context: Context) => {
    const { project, limited } = context.get(FOUND) as Opened;
    // One written down with the Worker is the operator's own.
    if (limited === undefined) return context.text("Not found.", 404);
    const { id, owner, name } = project;
    const account = await login.accountOf(context.req.raw);
    if (account === null) return context.redirect(`/sign-in?next=${encodeURIComponent(`/${owner}/${name}/delete`)}`, 303);
    // Asked now, and never from what's held, since this can't be taken back for long.
    if (!(await github.accessOf(project, account))?.admin) return context.html(notAdminPage(project), 403);
    if (context.req.method !== "POST") return context.html(deletePage({ owner, name, mistyped: false }));
    const form = new URLSearchParams(new TextDecoder().decode(await boundedBody(context, 16 * 1024, () => new HTTPException(413, { message: "This form is never this large." }))));
    if ((form.get("repository") ?? "").trim().toLowerCase() !== `${owner}/${name}`.toLowerCase()) return context.html(deletePage({ owner, name, mistyped: true }), 422);
    const asked = now();
    await config.deletions.ask(id, account);
    await setChanged(context, asked);
    // So this Worker stops showing it at once, as any other does within a minute.
    await byId(id, asked).catch(() => undefined);
    return context.html(deletedPage({ owner, name }));
  });

  // The headers come first, so they're on every answer: one that only a project that's here gives would say it is.
  app.use("/:owner/:repo/*", reviewHeaders, noStoreByDefault, arriving);
  app.use("/:owner/:repo/api/*", visibleToApi, sameOriginWrites(() => reviewOrigin));
  app.route(
    "/:owner/:repo/api",
    createReviewApi(async (context) => {
      const found = context.get(FOUND) as Opened;
      await found.ready();
      const { hosted, views } = context.get(SEEN_AS_PUBLIC) === false ? found.asPrivate : found.asPublic;
      return hostedReviewSource(hosted, views, {
        viewer: () => viewerOf(found, context.req.raw),
        decided: (comparison) => afterResponse(context, publishDecided(found, [comparison.batch.gitSha], comparison.batch.environment, comparison)),
      });
    }),
  );

  // The client routes for itself, so any other page of a project is its one document, told where it is.
  const servePage = async (context: Context) => {
    const { owner, repo } = context.req.param() as { owner: string; repo: string };
    const page = await config.assets.fetch(new Request(new URL("/", context.req.url)));
    if (!page.ok) throw new Error(`The client's document answered ${page.status}`);
    return context.html((await page.text()).replace("<head>", `<head><meta name="selfie-base" content="/${owner}/${repo}">`));
  };
  app.get("/:owner/:repo", visibleToPage, servePage);
  app.get("/:owner/:repo/limits", visibleToPage, async (context: Context, next: () => Promise<void>) => {
    const found = context.get(FOUND) as Opened;
    const { project, limited } = found;
    if (limited === undefined) return next();
    await found.ready();
    return context.html(limitsPage({ owner: project.owner, name: project.name, used: await limited.usage.read(), limits: limited.limits, pausedByOperator: limited.pausedByOperator, now: now() }));
  }, servePage);
  app.get("/:owner/:repo/*", visibleToPage, servePage);

  app.all("*", (context) => context.text("Not found.", 404));
  return app;
}
