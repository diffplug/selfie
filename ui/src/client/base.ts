import type { BatchView } from "../shared/api.ts";

/** What the server that served this page says in the meta tag of this name, or null. */
const meta = (name: string) => (typeof document === "undefined" ? null : (document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") ?? null));

// Where this page's project is. Locally there's only one, at the root, and in the cloud the Worker says,
// since a project's pages are under its name.
export const BASE = meta("selfie-base") ?? "";

/**
 * What this page names its keys for its project by (docs/specs/ui.md -> Kept): in the cloud its base, and on someone's
 * own machine what the local server says, the project's directory's name.
 */
export const SCOPE = meta("selfie-scope") ?? BASE;

/** The folder a local page is on, by name only, or in the cloud the project's name. */
export const FOLDER = meta("selfie-folder") ?? BASE.slice(1);

/** In the cloud: anyone can look, only the writer can decide, notes stay in the browser, and rendering on a person's own machine. */
export const isHosted = BASE !== "";

/** Where the addon answers, in Storybook, which has no review server: docs/specs/storybook-addon.md. */
export const ADDON_SERVER = meta("selfie-addon-server");

/** Anyone can on someone's own machine, and in the cloud, only whoever's signed in. */
export const canDecide = ({ actor }: Pick<BatchView, "actor">) => !isHosted || actor !== null;

/** Comes back to this page once signed in. */
export const signInHref = () => `/sign-in?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`;
