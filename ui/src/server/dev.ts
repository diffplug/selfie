// The client straight from its source, with Vite updating a page as its files change, for working on Selfie's own UI
// while using it. Only `--dev` loads this, and only a checkout has what it needs: docs/specs/ui.md -> Package.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { coded } from "./http.ts";
import type { ReviewClient } from "./local.ts";

const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Its updates go over `server`, so a page needs only the one port, behind a terminal's proxy too. */
export async function sourceClient(server: Server, log: (line: string) => void): Promise<ReviewClient> {
  if (!existsSync(path.join(UI, "src/client/main.tsx"))) {
    throw coded("usage", "--dev runs the review UI from its source, which only a checkout of Selfie has.");
  }
  const { createLogger, createServer } = await import("vite");
  const scriptNonce = randomBytes(16).toString("base64");
  const vite = await createServer({
    root: UI,
    configFile: path.join(UI, "vite.config.ts"),
    appType: "custom",
    customLogger: { ...createLogger("warn"), info: log, warn: log, warnOnce: log, error: log },
    html: { cspNonce: scriptNonce },
    // A Storybook build rewrites its own folders under the root, and would reload the page.
    optimizeDeps: { entries: ["index.html"] },
    server: {
      middlewareMode: true,
      hmr: { server },
      cors: false,
      watch: { ignored: ["**/storybook-static/**", "**/storybook-fixtures/**", "**/dist/**"] },
    },
  });
  return {
    mount: (app) =>
      app.use(async (context, next) => {
        const { incoming, outgoing } = context.env as { incoming: IncomingMessage; outgoing: ServerResponse };
        const passedOn = await new Promise<boolean>((resolve, reject) => {
          outgoing.once("close", () => resolve(false));
          vite.middlewares(incoming, outgoing, (error?: unknown) => (error === undefined ? resolve(true) : reject(error as Error)));
        });
        if (!passedOn) return RESPONSE_ALREADY_SENT;
        await next();
      }),
    page: async (url) => {
      const source = await readFile(path.join(UI, "index.html"), "utf8");
      // It's outside Vite's root, which only a build follows.
      return vite.transformIndexHtml(url, source.replace('href="../branding/', () => `href="/@fs${path.resolve(UI, "../branding")}/`));
    },
    scriptNonce,
    close: () => vite.close(),
  };
}
