// Notes, kept for the page as anything else it keeps is (./kept.ts), and handed to an agent by copy and paste: see
// docs/specs/feedback.md -> The shelf.
import { useCallback, useMemo, useState } from "react";
import type { NewNote, Note } from "../shared/api.ts";
import { describeNote } from "../shared/notes.ts";
import { plural } from "../shared/plural.ts";
import type { RequestError } from "./api.ts";
import { BASE, isHosted } from "./base.ts";
import { kept, useKept, useSession, useUnkept } from "./kept.ts";

export interface FeedbackState {
  /** Every note this page keeps, oldest first. */
  readonly notes: readonly Note[];
  /** Why the last change wasn't kept, though the page has it. */
  readonly error: RequestError | null;
  readonly clearError: () => void;
  readonly add: (note: NewNote) => Promise<void>;
  readonly remove: (note: Note) => Promise<void>;
  /** What to paste into an agent for these notes, the ones this page lists as pending. */
  readonly textFor: (pending: readonly Note[]) => string;
}

/** Where the notes a page shows were written: the branch of its batch, or with none, its commit. */
export interface NotesPlace {
  readonly branch: string | null;
  readonly gitSha: string | null;
}

/** Where a page keeps its notes: `docs/specs/feedback.md` -> Where notes are kept. */
export function notesKey(base: string, { branch, gitSha }: NotesPlace): string {
  if (base === "") return "selfie:notes:";
  return branch !== null ? `selfie:notes:${base}:branch:${branch}` : `selfie:notes:${base}:commit:${gitSha}`;
}

/** A note as a page kept it, which has no `renderedHash` or `removed` if it was kept before notes held them. */
type KeptNote = Omit<Note, "renderedHash" | "removed"> & Partial<Pick<Note, "renderedHash" | "removed">>;

const nextId = (notes: readonly Note[]) => Math.max(0, ...notes.map(({ id }) => id)) + 1;

/**
 * Whether a kept note is this one, by when it was written and what it says, never its `id` alone, since a change made
 * again on another tab's notes may number it anew and give its old number to another tab's note.
 */
const isNote =
  ({ at, story, text }: Omit<Note, "id">) =>
  (kept: Note) =>
    kept.at === at && kept.story === story && kept.text === text;

/**
 * Adds this note to the notes kept with it, as Note `id`, or the next free one if another note has that by now. A change
 * that isn't kept is made again on what every read brings (`./kept.ts`), so the note keeps its number unless another
 * tab gave the same one to a note of its own, and isn't added again when the server kept it but its answer was lost.
 */
export const adding =
  (note: Omit<Note, "id">, id: number) =>
  (notes: readonly Note[]): readonly Note[] =>
    notes.some(isNote(note)) ? notes : [...notes, { ...note, id: notes.some((kept) => kept.id === id) ? nextId(notes) : id }];

/** Removes this note. */
export const removing =
  (note: Note) =>
  (notes: readonly Note[]): readonly Note[] =>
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

/**
 * What to paste into an agent: these notes, under the batch each was written on, naming its image by hash, which
 * `selfie review <batch>` gives as a file. From the cloud, it first pulls the batch from `remote`, since an agent has
 * the repository and the CLI, where a link would need a browser signed in to a private repository.
 */
export function textForAgent(notes: readonly Note[], { folder, remote }: { readonly folder: string; readonly remote: string | null }): string {
  const count = plural(notes.length, "note");
  const [about, review, after] =
    remote === null
      ? [`the Storybook stories in the folder \`${folder}\`, as ${count}, written in Selfie's review`, "run `selfie review <batch>` there", "run `selfie render`, so the person sees the change"]
      : [`Storybook stories of ${folder}, as ${count}, written in Selfie's review in the cloud`, `run \`selfie pull --remote ${remote} <batch>\` to bring it here, then \`selfie review <batch>\``, "push, so Selfie renders the change"];
  const header = `Feedback on ${about}. For each render batch below, ${review}, which gives each story's images as files with their hashes. Each note names the image it's about by its hash. When you've acted on them, ${after}.`;
  const batches = [...new Set(notes.map(({ batchId }) => batchId))];
  const bodies = batches.flatMap((batchId) => [`Render batch ${batchId}:`, ...notes.filter((note) => note.batchId === batchId).map(describeNote)]);
  return [header, ...bodies].join("\n\n");
}

/** The notes kept for this place, the same in all its tabs, and none, keeping nothing, until the place is known. */
export function useFeedback(place: NotesPlace | null): FeedbackState {
  const key = place === null ? null : notesKey(BASE, place);
  const text = useKept(key);
  const notes = useMemo(() => notesOf(text), [text]);
  const { folder } = useSession();
  const [error, setError] = useState<RequestError | null>(null);
  // Said only while the server hasn't been seen to keep it, since a change whose answer was lost may have been kept.
  const unkept = useUnkept(key);

  const change = async (next: (notes: readonly Note[]) => readonly Note[]): Promise<void> => {
    if (key === null) return;
    setError(await kept.change(key, (now) => JSON.stringify(next(notesOf(now)))));
  };

  return {
    notes,
    error: unkept ? error : null,
    clearError: useCallback(() => setError(null), []),
    add: (note: NewNote) => change(adding({ ...note, at: Date.now() }, nextId(notes))),
    remove: (note) => change(removing(note)),
    textFor: (pending) => textForAgent(pending, { folder, remote: isHosted ? window.location.origin : null }),
  };
}
