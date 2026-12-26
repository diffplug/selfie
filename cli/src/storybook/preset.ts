// The Storybook addon, which Storybook loads for `addons: ["selfie.dev"]`. Only what Storybook's config takes, and none
// of its API, so one addon works in every version that takes it: docs/specs/storybook-addon.md.
import { SCRIPT_TAG } from "selfie-ui/live-story";
import type { AddonServer } from "./server.ts";

/** What Storybook gives each of these, of what they use. */
interface PresetOptions {
  readonly configType?: string;
  readonly configDir?: string;
}

// A built Storybook gets nothing, since it's what Selfie renders.
const isRunning = ({ configType }: PresetOptions) => configType === "DEVELOPMENT";

let started: Promise<AddonServer | null> | null = null;

/** One server for as long as Storybook runs, or null, saying why once, since Storybook should run whether or not this does. */
const serverFor = (options: PresetOptions): Promise<AddonServer | null> =>
  (started ??= import("./server.ts")
    .then(({ startAddonServer }) => startAddonServer({ cwd: options.configDir ?? process.cwd(), env: process.env }))
    .catch((error: unknown) => {
      console.warn(`Selfie's addon isn't running: ${(error as Error).message}${error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ERR_UNKNOWN_BUILTIN_MODULE" ? ` It needs Node 24.7.0 or later, and this is ${process.version}.` : ""}`);
      return null;
    }));

/** Storybook's own page, which gets the button and the shelf. */
export async function managerHead(head: string | undefined, options: PresetOptions): Promise<string> {
  const server = isRunning(options) ? await serverFor(options) : null;
  return (head ?? "") + (server?.head ?? "");
}

/** Every story's page, which gets the script that says what it shows. */
export async function previewHead(head: string | undefined, options: PresetOptions): Promise<string> {
  const server = isRunning(options) ? await serverFor(options) : null;
  return (head ?? "") + (server === null ? "" : SCRIPT_TAG);
}
