// The Worker at app.selfie.dev. Which projects it hosts is written down in `projects.ts`, in a secret for
// those whose names are private, and in Postgres for those added since. See docs/specs/cloud.md.
import { createBetterAuthWorker } from "@pgstencil/auth/better-auth-workers";
import type { ExecutionContext, Hono } from "hono";
import { D1BindingAdapter, type D1DatabaseLike } from "selfie-store/adapters/d1-binding";
import type { R2BucketLike } from "selfie-store/adapters/r2";
import { actionsTokens } from "./actions-tokens.ts";
import { createCloudApp } from "./app.ts";
import { WRITER, WRITER_GITHUB_ID } from "./auth.ts";
import { githubApp } from "./github.ts";
import { ERROR_PATH, pgstencilLogin, SUCCESS_PATH } from "./login.ts";
import { allProjects, writtenDown } from "./projects.ts";
import { loadLastCopies, loadProjects, registry } from "./registry.ts";
import type { RewindableObject } from "./rewind.ts";

export { ProjectObject } from "./project-object.ts";

interface Env {
  readonly ASSETS: { fetch(request: Request): Promise<Response> };
  readonly BLOBS: R2BucketLike;
  /** Each project's own database, by its repository's ID, which is missing if `wrangler.toml` doesn't bind it. */
  readonly [db: `DB_${string}`]: D1DatabaseLike | undefined;
  /** Each registered project's own database, by its repository's ID. */
  readonly PROJECTS: { getByName(name: string): RewindableObject };
  /** The projects whose names this public repository doesn't say, as `projects.ts` reads them. */
  readonly PRIVATE_PROJECTS?: string;
  /** Postgres, through an uncached Hyperdrive, holding sign-in's users, accounts, and sessions, and the registry of projects. */
  readonly HYPERDRIVE: { readonly connectionString: string };
  readonly APP_ORIGIN: string;
  /** The site each kept built Storybook has an origin of its own under. */
  readonly STORYBOOK_SITE: string;
  /** Where this service used to be, each answered with a permanent redirect to `APP_ORIGIN`. */
  readonly FORMER_ORIGINS: string;
  readonly AUTH_SECRET: string;
  /** The GitHub App's own OAuth client, which signing in uses. */
  readonly GITHUB_CLIENT_ID: string;
  readonly GITHUB_CLIENT_SECRET: string;
  readonly SELFIE_WRITER_TOKEN: string;
  readonly SELFIE_OPERATOR_TOKEN: string;
  /** Each project's own upload token, by its repository's ID, which is missing if it was never set. */
  readonly [uploadToken: `SELFIE_UPLOAD_TOKEN_${string}`]: string | undefined;
  readonly GITHUB_APP_ID: string;
  readonly GITHUB_APP_PRIVATE_KEY: string;
}

/** Only these reach the auth adapter, so no other secret is ever in its hands. */
type AuthEnv = Pick<Env, "HYPERDRIVE" | "APP_ORIGIN" | "AUTH_SECRET" | "GITHUB_CLIENT_ID" | "GITHUB_CLIENT_SECRET">;

const auth = createBetterAuthWorker<AuthEnv>({
  appName: "Selfie",
  sessionPolicy: "multiple",
  accountLinking: "explicit",
  allowMissingEmail: true,
  rememberLoginMethod: false,
  successPath: SUCCESS_PATH,
  errorPath: ERROR_PATH,
  // There's no email sign-in: the Worker never routes its requests to the adapter, and this sends nothing.
  email: () => ({
    send: async () => {
      throw new Error("Selfie has no email sign-in");
    },
  }),
});

/** Once per Worker's life, which is what lets a project's caches and a GitHub token last between requests. */
let app: Hono | null = null;

export default {
  fetch(request: Request, env: Env, context: ExecutionContext) {
    const authEnv: AuthEnv = {
      HYPERDRIVE: env.HYPERDRIVE,
      APP_ORIGIN: env.APP_ORIGIN,
      AUTH_SECRET: env.AUTH_SECRET,
      GITHUB_CLIENT_ID: env.GITHUB_CLIENT_ID,
      GITHUB_CLIENT_SECRET: env.GITHUB_CLIENT_SECRET,
    };
    app ??= createCloudApp({
      projects: allProjects(env.PRIVATE_PROJECTS).flatMap((project) => {
        const db = env[`DB_${project.id}`];
        if (db !== undefined) return [{ ...project, sql: new D1BindingAdapter(db), uploadToken: env[`SELFIE_UPLOAD_TOKEN_${project.id}`] }];
        // One project's missing database is no reason to take the others down.
        console.error(`wrangler.toml binds no DB_${project.id}, so that project isn't hosted.`);
        return [];
      }),
      registry: registry(async () => (await loadProjects(env.HYPERDRIVE.connectionString)).filter(({ id }) => !writtenDown(env.PRIVATE_PROJECTS, id))),
      registeredObject: (id) => env.PROJECTS.getByName(id),
      lastCopies: () => loadLastCopies(env.HYPERDRIVE.connectionString),
      bucket: env.BLOBS,
      reviewOrigin: env.APP_ORIGIN,
      storybookSite: env.STORYBOOK_SITE,
      formerOrigins: env.FORMER_ORIGINS.split(/\s+/).filter(Boolean),
      login: pgstencilLogin({
        origin: env.APP_ORIGIN,
        // The adapter opens and closes its own database connection on each request.
        auth: async (inner) => auth.fetch(inner, authEnv),
        writerGithubId: WRITER_GITHUB_ID,
        writerName: WRITER,
        signupUrl: "https://selfie.dev/",
        secret: env.AUTH_SECRET,
      }),
      writerToken: env.SELFIE_WRITER_TOKEN,
      operatorToken: env.SELFIE_OPERATOR_TOKEN,
      actions: actionsTokens(new URL(env.APP_ORIGIN).origin),
      passSecret: env.AUTH_SECRET,
      github: githubApp({ appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY }),
      assets: env.ASSETS,
    });
    return app.fetch(request, env, context);
  },
};
