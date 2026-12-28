// A note written in a running Storybook, with Selfie's addon, and what an agent's told of it. There's no batch and no
// image: the story ran from the working tree as it was. See docs/specs/storybook-addon.md.
import type { LiveNote, NoteBase } from "./api.ts";

/** The header a page sends the addon's server its token in, which only Storybook's own page was given. */
export const ADDON_TOKEN_HEADER = "X-Selfie-Addon-Token";
/** Where the addon's server takes a capture. */
export const ADDON_CAPTURES = "/captures";
/** The most a capture may be, at `selfie ui`'s `/api/captures` and the addon's: far more than a capture of a story the size of a screen, at any density. */
export const MAX_CAPTURE_BYTES = 16 * 1024 * 1024;

/** What a note in Storybook says of its story, besides what any note does. */
export interface StorybookNote extends NoteBase {
  readonly live: Pick<LiveNote, "viewport" | "box" | "capture" | "report"> & {
    /** What Controls and the toolbar changed, as Storybook writes them in its own URL, or null for nothing. */
    readonly args: string | null;
    readonly globals: string | null;
  };
}
