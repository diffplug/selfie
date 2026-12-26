// What the addon answers with: its script for Storybook's page, and a place for what that page captures, which it keeps
// in this machine's store, for `selfie image`. It answers on Storybook's own port, so it's there wherever that is, as
// through a forwarded port, or in a Storybook that takes no routes, on a port of its own. See
// docs/specs/storybook-addon.md.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkImageFile } from "selfie-store";
import { ADDON_CAPTURES, ADDON_TOKEN_HEADER } from "selfie-ui/addon";
import { openRepo } from "../git.ts";
import { projectSlug } from "../paths.ts";
import { openProject } from "../project.ts";

const LOOPBACK = "127.0.0.1";
const MAX_CAPTURE_BYTES = 16 * 1024 * 1024;
const CLIENT = fileURLToPath(new URL("../../../ui/dist-addon/", import.meta.url));
const FILES: Readonly<Record<string, string>> = { "/addon.js": "text/javascript; charset=utf-8", "/addon.css": "text/css; charset=utf-8" };

/** Where the addon's paths are on Storybook's own port. */
const MOUNTED = "/selfie-addon";

export interface Addon {
  /** What only Storybook's own page is given, and must send to keep a capture. */
  readonly token: string;
  /** What Storybook's page has in its head, with the addon answering at `base`. */
  readonly head: (base: string) => string;
  /** Answers one of the addon's paths. */
  readonly answer: (url: string, request: IncomingMessage, response: ServerResponse) => Promise<void>;
}

export interface AddonServer {
  readonly url: string;
  readonly close: () => Promise<void>;
}

/** Storybook on this machine, by whatever loopback name and port, which is all this server can be reached by. */
function isLoopbackOrigin(origin: string | undefined): origin is string {
  if (origin === undefined || !URL.canParse(origin)) return false;
  const { hostname } = new URL(origin);
  return hostname === LOOPBACK || hostname === "localhost" || hostname.endsWith(".localhost");
}

async function bodyOf(request: IncomingMessage): Promise<Uint8Array | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_CAPTURE_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const attribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const say = (response: ServerResponse, status: number, body: object) => {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
};

export async function createAddon({ cwd, env }: { readonly cwd: string; readonly env: NodeJS.ProcessEnv }): Promise<Addon> {
  const repo = await openRepo(cwd);
  const files = new Map(
    await Promise.all(
      Object.keys(FILES).map(async (name) => {
        const bytes = await readFile(path.join(CLIENT, name)).catch(() => {
          throw new Error("Its page isn't built. Run pnpm build:ui.");
        });
        return [name, bytes] as const;
      }),
    ),
  );
  const token = randomBytes(24).toString("base64url");

  const answer = async (url: string, request: IncomingMessage, response: ServerResponse): Promise<void> => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cache-Control", "no-store");
    const { method, headers } = request;
    const file = files.get(url);
    if (method === "GET" && file !== undefined) {
      // Anyone may load these, since they hold nothing of the project's.
      response.writeHead(200, { "Content-Type": FILES[url]!, "Cross-Origin-Resource-Policy": "cross-origin" });
      response.end(file);
      return;
    }
    if (url !== ADDON_CAPTURES || method !== "POST") return say(response, 404, { error: "No such route." });
    if (headers[ADDON_TOKEN_HEADER.toLowerCase()] !== token) return say(response, 403, { error: "Storybook has restarted since this page loaded. Reload it." });
    const png = await bodyOf(request);
    if (png === null) return say(response, 413, { error: `A capture is at most ${MAX_CAPTURE_BYTES} bytes.` });
    try {
      if (checkImageFile(png).format !== "PNG") return say(response, 400, { error: "A capture must be a PNG." });
    } catch {
      return say(response, 400, { error: "That isn't a PNG." });
    }
    // Opened for each, which is seldom, so a Storybook left running holds nothing of the store's.
    const project = await openProject({ cwd, env });
    try {
      say(response, 200, { imageHash: (await project.store.putImage(png)).hash });
    } finally {
      project.close();
    }
  };

  return {
    token,
    head: (base) => {
      const metas = { "selfie-addon-server": base, "selfie-addon-token": token, "selfie-scope": projectSlug(repo), "selfie-folder": path.basename(repo.root) };
      return `${Object.entries(metas)
        .map(([name, content]) => `<meta name="${name}" content="${attribute(content)}">`)
        .join("")}<script defer src="${attribute(base)}/addon.js"></script>`;
    },
    answer: (url, request, response) =>
      answer(url, request, response).catch((error: unknown) => {
        if (!response.headersSent) response.writeHead(500, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: (error as Error).message }));
      }),
  };
}

/** From Storybook's page, so through whatever port or path that page was reached by. */
export const MOUNTED_BASE = `.${MOUNTED}`;

/**
 * Answers the addon's paths on Storybook's own server, and leaves it any other. No CORS headers, so only its own page
 * can send the token.
 */
export const mounted =
  (addon: Addon) =>
  (request: IncomingMessage, response: ServerResponse, next: () => void): void => {
    const url = (request.url ?? "").split("?", 1)[0]!;
    if (!url.startsWith(`${MOUNTED}/`)) return next();
    void addon.answer(url.slice(MOUNTED.length), request, response);
  };

/** A server of the addon's own, on loopback, for a Storybook on this machine, by whatever port it's on. */
export async function startAddonServer(addon: Addon): Promise<AddonServer> {
  let hosts: readonly string[] = [];
  const server = createServer((request, response) => {
    // So a site that points its own DNS name here gets nothing.
    if (!hosts.includes(request.headers.host ?? "")) return say(response, 403, { error: "This server only answers to its own loopback address." });
    const { url = "/", method, headers } = request;
    if (url === ADDON_CAPTURES) {
      if (!isLoopbackOrigin(headers.origin)) return say(response, 403, { error: "Only a Storybook on this machine can keep a capture." });
      response.setHeader("Access-Control-Allow-Origin", headers.origin);
      response.setHeader("Vary", "Origin");
      if (method === "OPTIONS") {
        response.writeHead(204, { "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": `Content-Type, ${ADDON_TOKEN_HEADER}` });
        response.end();
        return;
      }
    }
    void addon.answer(url, request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, LOOPBACK, resolve);
  });
  // Storybook's life is its own.
  server.unref();
  const { port } = server.address() as AddressInfo;
  hosts = [`${LOOPBACK}:${port}`, `localhost:${port}`];
  return { url: `http://${LOOPBACK}:${port}`, close: () => new Promise((resolve) => void server.close(() => resolve())) };
}
