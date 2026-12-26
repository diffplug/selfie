// What a note says, and whether it's been acted on, for any page.
import { isUndecided, type ComparedRender } from "selfie-store";
import type { LiveNote, Note, NoteBase } from "./api.ts";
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

/** A note as a page kept it, which has no `renderedHash` or `removed` if it was kept before notes held them. */
type KeptNote = Omit<Note, "renderedHash" | "removed"> & Partial<Pick<Note, "renderedHash" | "removed">>;

export const nextId = (notes: readonly NoteBase[]) => Math.max(0, ...notes.map(({ id }) => id)) + 1;

/**
 * Whether a kept note is this one, by when it was written and what it says, never its `id` alone, since a change made
 * again on another tab's notes may number it anew and give its old number to another tab's note.
 */
const isNote =
  ({ at, story, text }: Omit<NoteBase, "id">) =>
  (kept: NoteBase) =>
    kept.at === at && kept.story === story && kept.text === text;

/**
 * Adds this note to the notes kept with it, as Note `id`, or the next free one if another note has that by now. A change
 * that isn't kept is made again on what every read brings (`ui/src/client/kept.ts`), so the note keeps its number
 * unless another tab gave the same one to a note of its own, and isn't added again when the server kept it but its
 * answer was lost.
 */
export const adding =
  <N extends NoteBase>(note: Omit<N, "id">, id: number) =>
  (notes: readonly N[]): readonly N[] =>
    notes.some(isNote(note)) ? notes : [...notes, { ...note, id: notes.some((kept) => kept.id === id) ? nextId(notes) : id } as N];

/** Removes this note. */
export const removing =
  <N extends NoteBase>(note: N) =>
  (notes: readonly N[]): readonly N[] =>
    notes.filter((kept) => !isNote(note)(kept));

/**
 * The notes kept as this text. One with no `renderedHash` reads as written on the story's own image, as most are, and
 * one with no `removed` as written on a story that wasn't gone, so it never rejects a removal nobody rejected.
 */
export function notesOf(text: string | null): readonly Note[] {
  try {
    const held = JSON.parse(text ?? "[]") as unknown;
    return Array.isArray(held) ? (held as KeptNote[]).map((note) => ({ ...note, renderedHash: note.renderedHash === undefined ? note.imageHash : note.renderedHash, removed: note.removed ?? false })) : [];
  } catch {
    return [];
  }
}

/** Where on a live story a note was written, for the text for an agent. */
const describeLive = ({ side, viewport, box }: LiveNote): string =>
  `, written on ${side === "golden" ? "its golden's" : "its"} live story at ${viewport.width}×${viewport.height}${box === null ? "" : `, in the box ${describeBox(box)} of it`}`;

/** A note in the text for an agent, naming its image by hash, for the agent to find the image itself. */
export const describeNote = ({ id, story, imageHash, box, text, live }: Note): string =>
  `Note ${id}, on ${story}${imageHash === null ? ", which has no image" : `, image ${imageHash}`}${box === null ? "" : `, in the box ${describeBox(box)}`}${live === undefined ? "" : describeLive(live)}:\n${text}`;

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
