// The local half of the seam: which hosts may ask a server on this machine, and how Node serves it.
import { existsSync, lstatSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import type { Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type MiddlewareHandler } from "hono";
import { html } from "hono/html";
import type { LocalReviewSource } from "../shared/api.ts";
import { createReviewApi, failure, pageHeaders, sameOriginWrites } from "./app.ts";
import { coded, errorCodes } from "./http.ts";
import { keptStorybookRoutes, storybookHeaders, type StorybookFileReader } from "./storybook.ts";

const LOOPBACK = "127.0.0.1";

/** Both names this server answers to, since each is its own origin to a browser. */
const loopbackOrigins = (port: number): readonly string[] => [`http://${LOOPBACK}:${port}`, `http://localhost:${port}`];

/**
 * Refuses a request not addressed to this server by a loopback name, so a site that points its own
 * DNS name at 127.0.0.1 can't read anything. `port` is asked per request, since listening decides it.
 */
function loopbackHosts(port: () => number): MiddlewareHandler {
  return async (context, next) => {
    if (!loopbackOrigins(port()).includes(`http://${context.req.header("host")}`)) {
      return context.json(failure("bad-host", "This server only answers to its own loopback address."), 403);
    }
    await next();
  };
}

function cacheAs(value: string): MiddlewareHandler {
  return async (context, next) => {
    await next();
    if (context.res.ok) context.res.headers.set("Cache-Control", value);
  };
}

/** What a built Storybook has, so that a directory that isn't one is never served. Neither may be a symlink. */
export function isBuiltStorybook(dir: string): boolean {
  try {
    return lstatSync(dir).isDirectory() && lstatSync(path.join(dir, "iframe.html")).isFile();
  } catch {
    return false;
  }
}

/**
 * The regular files a build owns, without following a symlink to a file or directory. A fresh list for each request
 * lets a running `selfie ui` see a rebuild, while keeping a checkout from making the server read outside the build.
 */
async function buildFiles(root: string): Promise<ReadonlySet<string>> {
  const files = new Set<string>();
  const list = async (directory: string): Promise<void> => {
    const entries = await readdir(path.join(root, directory), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isFile()) files.add(directory + entry.name);
      else if (entry.isDirectory()) await list(`${directory}${entry.name}/`);
    }
  };
  await list("");
  return files;
}

/** The exactly listed file a URL path names, or a directory's index, with no filesystem-dependent lookup. */
function servedBuildFile(files: ReadonlySet<string>, pathname: string): string | null {
  let named: string;
  try {
    named = path.posix.normalize(`.${decodeURIComponent(pathname)}`);
  } catch {
    return null;
  }
  if (files.has(named)) return named;
  const index = path.posix.join(named, "index.html");
  return files.has(index) ? index : null;
}

/**
 * A built Storybook, read only, ready for any Hono caller. It's the code of whatever branch was
 * built, so it must never share an origin with the review API (`docs/specs/access.md`).
 */
export function createStorybookApp({
  dir,
  port,
  readStorybookFile,
  reviewOrigins,
}: {
  readonly dir: string;
  readonly port: () => number;
  /** A file of a kept built Storybook, or null. */
  readonly readStorybookFile: StorybookFileReader;
  /** The review pages allowed to show its stories in a frame. */
  readonly reviewOrigins: () => readonly string[];
}): Hono {
  const app = new Hono();
  app.use(storybookHeaders(reviewOrigins));
  app.use(loopbackHosts(port));
  app.route("/", keptStorybookRoutes(readStorybookFile));
  app.use(cacheAs("no-store"));
  app.use(async (context, next) => {
    if (context.req.method !== "GET" && context.req.method !== "HEAD") return context.text("Only to read.", 405);
    if (!isBuiltStorybook(dir)) return context.text("There's no built Storybook here.", 404);
    return next();
  });
  app.use("*", async (context, next) => {
    const file = servedBuildFile(await buildFiles(dir), context.req.path);
    if (file === null) return next();
    return serveStatic({ root: dir, path: file })(context, next);
  });
  return app;
}

/** The whole local app, ready for any Hono caller, which lets a test skip the socket. */
export function createLocalApp({
  source,
  port,
  clientDir,
  storybookOrigin,
}: {
  readonly source: LocalReviewSource;
  readonly port: () => number;
  /** The built client, served for everything that isn't `/api`. */
  readonly clientDir: string;
  /** Where a hosted Storybook is, whose stories the page may show in a frame. */
  readonly storybookOrigin?: string | undefined;
}): Hono {
  const app = new Hono();
  app.use(errorCodes);
  app.use(pageHeaders(storybookOrigin));
  app.use(loopbackHosts(port));
  app.use(sameOriginWrites((context) => `http://${context.req.header("host")}`));
  app.route("/api", createReviewApi(source));
  app.use("/assets/*", cacheAs("public, max-age=31536000, immutable"), serveStatic({ root: clientDir }));
  // Vite names an asset by its content, so a missing one is never the page below.
  app.all("/assets/*", (context) => context.notFound());
  // The client routes for itself, so any other page is its one document, named for what it's on as the Worker names
  // a cloud page for its project (docs/specs/ui.md -> Kept). A function, so a `$` in a folder's name is never a replacement pattern.
  const named = html`<head><meta name="selfie-scope" content="${source.scope}"><meta name="selfie-folder" content="${source.folder}">`.toString();
  app.get("*", cacheAs("no-store"), async (context) => {
    const page = await readFile(path.join(clientDir, "index.html"), "utf8").catch(() => null);
    return page === null ? context.notFound() : context.html(page.replace("<head>", () => named));
  });
  return app;
}

export interface LocalServer {
  readonly url: string;
  readonly port: number;
  readonly close: () => Promise<void>;
}

/** Listens on loopback only. `port` 0 asks the system for a free one. */
export async function serveLocal({
  source,
  port,
  // Where `vite build` puts the client.
  clientDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist"),
  storybookOrigin,
}: {
  readonly source: LocalReviewSource;
  readonly port: number;
  readonly clientDir?: string | undefined;
  readonly storybookOrigin?: string | undefined;
}): Promise<LocalServer> {
  if (!existsSync(path.join(clientDir, "index.html"))) {
    throw coded("ui-not-built", "The review UI isn't built yet. Run: pnpm --filter selfie-ui build");
  }
  return listen(port, (actual) => createLocalApp({ source, port: actual, clientDir, storybookOrigin }));
}

/** Hosts a built Storybook on a free loopback port, whether or not it has been built yet. */
export function serveStorybook({
  dir,
  readStorybookFile,
  reviewOrigins,
}: {
  readonly dir: string;
  readonly readStorybookFile: StorybookFileReader;
  readonly reviewOrigins: () => readonly string[];
}): Promise<LocalServer> {
  return listen(0, (actual) => createStorybookApp({ dir, port: actual, readStorybookFile, reviewOrigins }));
}

async function listen(requested: number, appFor: (port: () => number) => Hono): Promise<LocalServer> {
  let port = requested;
  const app = appFor(() => port);
  // What's still being answered, which may read a store its caller closes once this server has.
  const answering = new Set<Response | Promise<Response>>();
  const fetch = async (request: Request, env: unknown) => {
    const answer = app.fetch(request, env);
    answering.add(answer);
    try {
      return await answer;
    } finally {
      answering.delete(answer);
    }
  };
  const server = await new Promise<ServerType>((resolve, reject) => {
    const listening = serve({ fetch, hostname: LOOPBACK, port: requested }, (info) => {
      port = info.port;
      resolve(listening);
    });
    listening.once("error", reject);
  });
  return {
    url: `http://${LOOPBACK}:${port}/`,
    port,
    close: async () => {
      const closed = new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      // A browser's idle keep-alive connection would otherwise hold this open, and a request whose
      // body is still arriving would hold its answer open.
      (server as Server).closeAllConnections();
      // Its own failure is the request's to answer, not the close's.
      await Promise.allSettled(answering);
      await closed;
    },
  };
}

/**
 * The review page and the Storybook it frames. Each must name the other's origin, and the review
 * page's source needs the Storybook's address, so the Storybook listens first, and only then learns
 * who may frame it. Nothing can ask it before the review page has an address to ask from.
 */
export async function serveReviewWithStorybook({
  source,
  port,
  clientDir,
  dir,
  readStorybookFile,
}: {
  readonly source: (storybookUrl: string) => LocalReviewSource;
  readonly port: number;
  readonly clientDir?: string | undefined;
  readonly dir: string;
  readonly readStorybookFile: StorybookFileReader;
}): Promise<{ readonly review: LocalServer; readonly storybook: LocalServer; readonly close: () => Promise<void> }> {
  let reviewOrigins: readonly string[] = [];
  const storybook = await serveStorybook({ dir, readStorybookFile, reviewOrigins: () => reviewOrigins });
  try {
    const review = await serveLocal({ source: source(storybook.url), port, clientDir, storybookOrigin: new URL(storybook.url).origin });
    reviewOrigins = loopbackOrigins(review.port);
    return { review, storybook, close: async () => void (await Promise.all([review.close(), storybook.close()])) };
  } catch (error) {
    await storybook.close();
    throw error;
  }
}
