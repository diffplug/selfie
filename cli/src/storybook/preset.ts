// The Storybook addon, which Storybook loads for `addons: ["selfie.dev"]`. Only what Storybook's config takes, and none
// of its API, so one addon works in every version that takes it: docs/specs/storybook-addon.md.
import type { IncomingMessage, ServerResponse } from "node:http";
import { SCRIPT_TAG } from "selfie-ui/live-story";
import type { Addon } from "./server.ts";

/** What Storybook gives each of these, of what they use. */
interface PresetOptions {
  readonly configType?: string;
  readonly configDir?: string;
}

// A built Storybook gets nothing, since it's what Selfie renders.
const isRunning = ({ configType }: PresetOptions) => configType === "DEVELOPMENT";

let made: Promise<Addon | null> | null = null;

/** One for as long as Storybook runs, or null, saying why once, since Storybook should run whether or not this does. */
const addonFor = (options: PresetOptions): Promise<Addon | null> =>
  (made ??= import("./server.ts")
    .then(({ createAddon }) => createAddon({ cwd: options.configDir ?? process.cwd(), env: process.env }))
    .catch((error: unknown) => {
      console.warn(`Selfie's addon isn't running: ${(error as Error).message}${error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ERR_UNKNOWN_BUILTIN_MODULE" ? ` It needs Node 24.7.0 or later, and this is ${process.version}.` : ""}`);
      return null;
    }));

/** Where Storybook's page finds the addon, once something answers there. */
let base: Promise<string> | null = null;

/** Storybook's own server, from version 9 on, which asks this before it makes any page. */
export async function experimental_devServer<App extends { use: (handler: (request: IncomingMessage, response: ServerResponse, next: () => void) => void) => unknown }>(app: App, options: PresetOptions): Promise<App> {
  const addon = await addonFor(options);
  if (addon !== null) {
    const { mounted, MOUNTED_BASE } = await import("./server.ts");
    app.use(mounted(addon));
    base = Promise.resolve(MOUNTED_BASE);
  }
  return app;
}

/** Storybook's own page, which gets the button and the shelf. */
export async function managerHead(head: string | undefined, options: PresetOptions): Promise<string> {
  const addon = isRunning(options) ? await addonFor(options) : null;
  if (addon === null) return head ?? "";
  // Nobody asked for a route, so this Storybook takes none.
  base ??= import("./server.ts").then(async ({ startAddonServer }) => (await startAddonServer(addon)).url);
  return (head ?? "") + addon.head(await base);
}

/** Every story's page, which gets the script that says what it shows. */
export async function previewHead(head: string | undefined, options: PresetOptions): Promise<string> {
  const addon = isRunning(options) ? await addonFor(options) : null;
  return (head ?? "") + (addon === null ? "" : SCRIPT_TAG);
}
