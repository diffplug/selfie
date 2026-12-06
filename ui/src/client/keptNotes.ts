// Notes, kept for the page as anything else it keeps is (./kept.ts), and handed to an agent by copy and paste: see
// docs/specs/feedback.md -> The shelf.
import { useCallback, useMemo, useState } from "react";
import type { NewNote, Note } from "../shared/api.ts";
import { describeNote } from "../shared/notes.ts";
import { plural } from "../shared/plural.ts";
import type { RequestError } from "./api.ts";
import { BASE, isHosted } from "./base.ts";
import { kept, useKept, useSession } from "./kept.ts";

export interface FeedbackState {
  /** Every note this page keeps, oldest first. */
  readonly notes: readonly Note[];
  /** Why the last change didn't happen. */
  readonly error: RequestError | null;
  readonly clearError: () => void;
  /** True if the note was kept. */
  readonly add: (note: NewNote) => Promise<boolean>;
  readonly remove: (id: number) => Promise<void>;
  /** What to paste into an agent for these notes, the ones this page lists as pending. */
  readonly textFor: (pending: readonly Note[]) => string;
}

/** Where the notes a page shows were written: the branch of its batch, or with none, its commit. */
export interface NotesPlace {
  readonly branch: string | null;
  readonly gitSha: string | null;
}

/**
 * Where a page keeps its notes. On someone's own machine, the worktree's, since its file is already the folder's. In
 * the cloud, one pull request's, which is its branch, as the cloud finds a batch's pull request by its branch, so
 * notes on one never reach another's agent (`docs/specs/feedback.md` -> Where notes are kept).
 */
export function notesKey(base: string, { branch, gitSha }: NotesPlace): string {
  if (base === "") return "selfie:notes:";
  return branch !== null ? `selfie:notes:${base}:branch:${branch}` : `selfie:notes:${base}:commit:${gitSha}`;
}

function notesOf(text: string | null): readonly Note[] {
  try {
    const held = JSON.parse(text ?? "[]") as unknown;
    return Array.isArray(held) ? (held as Note[]) : [];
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

/** The notes kept for this place, the same in all its tabs. */
export function useFeedback(place: NotesPlace): FeedbackState {
  const key = notesKey(BASE, place);
  const text = useKept(key);
  const notes = useMemo(() => notesOf(text), [text]);
  const { folder } = useSession();
  const [error, setError] = useState<RequestError | null>(null);

  const change = async (next: (notes: readonly Note[]) => readonly Note[]): Promise<boolean> => {
    const failed = await kept.set(key, JSON.stringify(next(notesOf(kept.get(key)))));
    setError(failed);
    return failed === null;
  };

  return {
    notes,
    error,
    clearError: useCallback(() => setError(null), []),
    add: (note: NewNote) => change((all) => [...all, { ...note, id: Math.max(0, ...all.map(({ id }) => id)) + 1, at: Date.now() }]),
    remove: async (id) => void (await change((all) => all.filter((note) => note.id !== id))),
    textFor: (pending) => textForAgent(pending, { folder, remote: isHosted ? window.location.origin : null }),
  };
}
