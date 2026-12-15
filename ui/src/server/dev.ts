// The client straight from its source, with Vite updating a page as its files change, for working on Selfie's own UI
// while using it. Only `--dev` loads this, and only a checkout has what it needs: docs/specs/ui.md -> Package.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import path from "node:path";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { requireClientSource, type ReviewClient } from "./local.ts";

/** The client in the `selfie-ui` package at `root`. Its updates go over `server`, so a page needs only the one port, behind a terminal's proxy too. */
export async function sourceClient(root: string, server: Server, log: (line: string) => void): Promise<ReviewClient> {
  requireClientSource();
  const { createLogger, createServer } = await import("vite");
  const scriptNonce = randomBytes(16).toString("base64");
  const vite = await createServer({
    root,
    configFile: path.join(root, "vite.config.ts"),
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
    mount: (app, headers) =>
      app.use(async (context, next) => {
        const { incoming, outgoing } = context.env as { incoming: IncomingMessage; outgoing: ServerResponse };
        // Vite writes its answer to the socket itself, past every middleware that would add these.
        for (const [name, value] of await headers()) outgoing.setHeader(name, value);
        const passedOn = await new Promise<boolean>((resolve, reject) => {
          outgoing.once("close", () => resolve(false));
          vite.middlewares(incoming, outgoing, (error?: unknown) => (error === undefined ? resolve(true) : reject(error as Error)));
        });
        if (!passedOn) return RESPONSE_ALREADY_SENT;
        await next();
      }),
    page: async (url) => {
      const source = await readFile(path.join(root, "index.html"), "utf8");
      // It's outside Vite's root, which only a build follows.
      return vite.transformIndexHtml(url, source.replace('href="../branding/', () => `href="/@fs${path.resolve(root, "../branding")}/`));
    },
    scriptNonce,
    close: () => vite.close(),
  };
}
