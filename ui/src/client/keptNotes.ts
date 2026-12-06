// Notes, kept for the page as anything else it keeps is (./kept.ts), and handed to an agent by copy and paste: see
// docs/specs/feedback.md -> The shelf.
import { useCallback, useMemo, useState } from "react";
import type { NewNote, Note } from "../shared/api.ts";
import { describeNote } from "../shared/notes.ts";
import { plural } from "../shared/plural.ts";
import { RequestError } from "./api.ts";
import { BASE, isHosted } from "./base.ts";
import type { FeedbackState } from "./hooks.ts";
import { kept, useKept, useSession } from "./kept.ts";

// One project's, since a browser may have several open in the cloud.
const NOTES_KEY = `selfie:notes:${BASE}`;

function notesOf(text: string | null): readonly Note[] {
  try {
    const held = JSON.parse(text ?? "[]") as unknown;
    return Array.isArray(held) ? (held as Note[]) : [];
  } catch {
    return [];
  }
}

const NOT_KEPT = isHosted
  ? new RequestError("storage-refused", "This browser wouldn't keep that, so it's gone. Is storage blocked, or is this a private window?")
  : new RequestError("unreachable", "Selfie's server didn't keep that, so it's gone when this page is. Is selfie ui still running?");

/**
 * What to paste into an agent: these notes, under the batch each was written on, naming its image by hash, which
 * `selfie review <batch>` gives as a file. From the cloud, it first pulls the batch from `remote`, since an agent has
 * the repository and the CLI, where a link would need a browser signed in to a private repository.
 */
export function textForAgent(notes: readonly Note[], { folder, remote }: { readonly folder: string; readonly remote: string | null }): string {
  const count = plural(notes.length, "note");
  const header =
    remote === null
      ? `Feedback on the Storybook stories in the folder \`${folder}\`, as ${count}, written in Selfie's review. For each render batch below, run \`selfie review <batch>\` there, which gives each story's images as files with their hashes. Each note names the image it's about by its hash. When you've acted on them, run \`selfie render\`, so the person sees the change.`
      : `Feedback on Storybook stories of ${folder}, as ${count}, written in Selfie's review in the cloud. For each render batch below, run \`selfie pull --remote ${remote} <batch>\` to bring it here, then \`selfie review <batch>\`, which gives each story's images as files with their hashes. Each note names the image it's about by its hash. When you've acted on them, push, so Selfie renders the change.`;
  const batches = [...new Set(notes.map(({ batchId }) => batchId))];
  const bodies = batches.flatMap((batchId) => [
    `Render batch ${batchId}:`,
    ...notes.filter((note) => note.batchId === batchId).map((note) => describeNote(note)),
  ]);
  return [header, ...bodies].join("\n\n");
}

/** This page's notes, the same in all its tabs. */
export function useFeedback(): FeedbackState {
  const text = useKept(NOTES_KEY);
  const notes = useMemo(() => notesOf(text), [text]);
  const { folder } = useSession();
  const [failed, setFailed] = useState(false);

  const change = async (next: (notes: readonly Note[]) => readonly Note[]): Promise<boolean> => {
    const done = await kept.set(NOTES_KEY, JSON.stringify(next(notesOf(kept.get(NOTES_KEY)))));
    setFailed(!done);
    return done;
  };

  return {
    notes,
    error: failed ? NOT_KEPT : null,
    clearError: useCallback(() => setFailed(false), []),
    add: (note: NewNote) => change((all) => [...all, { ...note, id: Math.max(0, ...all.map(({ id }) => id)) + 1, at: Date.now() }]),
    remove: async (id) => void (await change((all) => all.filter((note) => note.id !== id))),
    textFor: (pending) => textForAgent(pending, { folder, remote: isHosted ? window.location.origin : null }),
  };
}
