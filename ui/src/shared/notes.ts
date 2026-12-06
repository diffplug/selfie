// What counts as a note, for the routes, the CLI, and the page alike.
import { isUndecided, type ComparedRender } from "selfie-store";
import type { Note } from "./api.ts";
import { describeBox } from "./hunks.ts";

export const MAX_NOTE_CHARACTERS = 10_000;

export const isNoteText = (text: unknown): text is string => typeof text === "string" && text.trim() !== "" && text.length <= MAX_NOTE_CHARACTERS;

export const isNoteId = (id: number) => Number.isSafeInteger(id) && id >= 1;

/** A note in the text for an agent, naming its image by hash where the agent has to find the image itself. */
export const describeNote = ({ id, story, imageHash, box, text }: Note, { withImage }: { readonly withImage: boolean }): string =>
  `Note ${id}, on ${story}${!withImage ? "" : imageHash === null ? ", which has no image" : `, image ${imageHash}`}${box === null ? "" : `, in the box ${describeBox(box)}`}:\n${text}`;

/**
 * Whether a batch shows a note's been acted on: it was rendered after the note was written, and its story has another
 * image there. `imageOf` is undefined for a story the batch says nothing about, which says nothing about the note.
 */
export const isActedOn = (note: Note, batch: { readonly startedAt: number }, imageOf: (story: string) => string | null | undefined): boolean => {
  if (batch.startedAt <= note.at) return false;
  const image = imageOf(note.story);
  return image !== undefined && image !== note.imageHash;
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
 * The stories whose image here has a note on that very image, and isn't approved: rejected, until the image is
 * approved, or a new one replaces it. Nothing stores it as a decision.
 */
export function rejectedStories(notes: readonly Note[], rows: readonly ComparedRender[]): ReadonlySet<string> {
  const noted = new Set(notes.map(({ story, imageHash }) => `${story}\n${imageHash}`));
  return new Set(rows.filter((row) => isUndecided(row) && noted.has(`${row.story}\n${row.imageHash}`)).map(({ story }) => story));
}
