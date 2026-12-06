// What a note says, and whether it's been acted on, for any page.
import { isUndecided, type ComparedRender } from "selfie-store";
import type { Note } from "./api.ts";
import { describeBox } from "./hunks.ts";

/** Where the notes a page shows were written: the branch of its batch, or with none, its commit. */
export interface NotesPlace {
  readonly branch: string | null;
  readonly gitSha: string | null;
}

/**
 * Where a page keeps its notes, under its scope (`docs/specs/ui.md` -> Kept): `docs/specs/feedback.md` -> Where notes
 * are kept.
 */
export const notesKey = (scope: string, { branch, gitSha }: NotesPlace): string =>
  branch !== null ? `selfie:notes:${scope}:branch:${branch}` : `selfie:notes:${scope}:commit:${gitSha}`;

/** A note in the text for an agent, naming its image by hash, for the agent to find the image itself. */
export const describeNote = ({ id, story, imageHash, box, text }: Note): string =>
  `Note ${id}, on ${story}${imageHash === null ? ", which has no image" : `, image ${imageHash}`}${box === null ? "" : `, in the box ${describeBox(box)}`}:\n${text}`;

/**
 * Whether a batch shows a note's been acted on: it was rendered after the note was written, and has another image of
 * its story than the story had then. `imageOf` is null or undefined for a story the batch has no image of, whether
 * it's gone from it, failed with nothing rendered, or isn't in it, which says nothing about the note.
 */
export const isActedOn = (note: Note, batch: { readonly startedAt: number }, imageOf: (story: string) => string | null | undefined): boolean => {
  if (batch.startedAt <= note.at) return false;
  const image = imageOf(note.story);
  return image != null && image !== note.renderedHash;
};

/** The notes still for an agent to act on, as of this batch, or all of them with none to go by. */
export const pendingNotes = (notes: readonly Note[], batch: { readonly startedAt: number } | null, imageOf: (story: string) => string | null | undefined): readonly Note[] =>
  batch === null ? notes : notes.filter((note) => !isActedOn(note, batch, imageOf));

/** The image the newest note on a story is on, whichever image that was, and whether or not it's been acted on. */
export const newestNotedImage = (notes: readonly Note[], story: string): string | null =>
  notes.filter((note) => note.story === story).findLast(({ imageHash }) => imageHash !== null)?.imageHash ?? null;

/**
 * What a story's image is compared with: its golden, or with none, the image its newest note is
 * on, so an agent's change to an added story shows as one. Only to look at: a decision is on the image.
 */
export function comparedImage(
  { imageHash, goldenHash }: { readonly imageHash: string | null; readonly goldenHash: string | null },
  notedImage: string | null,
): { readonly hash: string; readonly layer: "golden" | "noted" } | null {
  if (goldenHash !== null) return { hash: goldenHash, layer: "golden" };
  return imageHash !== null && notedImage !== null && notedImage !== imageHash ? { hash: notedImage, layer: "noted" } : null;
}

/**
 * Whether a note is on a story's very image here. A story with no image here, removed or failed with nothing rendered,
 * shows its golden as its image, so a note on that is on it if written while the story had no image, and was gone
 * just as it is here: one on the golden of a story that failed then isn't on its removal now, nor the reverse.
 */
export const isOnImageOf = (note: Note, { story, state, imageHash, goldenHash }: Pick<ComparedRender, "story" | "state" | "imageHash" | "goldenHash">): boolean =>
  note.story === story &&
  (imageHash === null ? note.renderedHash === null && note.removed === (state === "removed") && note.imageHash === goldenHash : note.imageHash === imageHash);

/**
 * The stories with a note on their very image here, and not approved: rejected, until the image is approved, or a
 * new one replaces it. Nothing stores it as a decision.
 */
export const rejectedStories = (notes: readonly Note[], rows: readonly Pick<ComparedRender, "story" | "state" | "decision" | "imageHash" | "goldenHash">[]): ReadonlySet<string> =>
  new Set(rows.filter((row) => isUndecided(row) && notes.some((note) => isOnImageOf(note, row))).map(({ story }) => story));
