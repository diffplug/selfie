// Notes in the cloud, which nothing there stores yet, so they're kept in this browser, and an agent gets them by copy
// and paste: see docs/specs/feedback.md -> In the cloud.
import { useCallback, useEffect, useState } from "react";
import type { FeedbackView, NewNote, Note } from "../shared/api.ts";
import { describeBox } from "../shared/hunks.ts";
import { RequestError } from "./api.ts";
import { BASE } from "./base.ts";
import type { FeedbackState } from "./hooks.ts";

// One project's, since a browser may have several open.
const storageKey = () => `selfie:notes:${BASE}`;

function readNotes(): readonly Note[] {
  try {
    const kept = JSON.parse(localStorage.getItem(storageKey()) ?? "[]") as unknown;
    return Array.isArray(kept) ? (kept as Note[]) : [];
  } catch {
    return [];
  }
}

/** False if the browser refused, in a private window or with storage blocked, which the page then says. */
function writeNotes(notes: readonly Note[]): boolean {
  try {
    localStorage.setItem(storageKey(), JSON.stringify(notes));
    return true;
  } catch {
    return false;
  }
}

const STORAGE_REFUSED = new RequestError("storage-refused", "This browser wouldn't keep that, so it's gone. Is storage blocked, or is this a private window?");

/**
 * What to paste into an agent: every pending note, under the batch it was written on, naming its image by hash. An
 * agent has the repository and the CLI, so it pulls the batch and reviews it for the images, where a link would need a
 * browser signed in to a private repository. See docs/specs/feedback.md -> In the cloud.
 */
export function textForAgentFromBrowser(notes: readonly Note[], project: string, remote: string): string {
  const header = `Feedback on Storybook stories of ${project}, as ${notes.length === 1 ? "1 note" : `${notes.length} notes`}, written in Selfie's review in the cloud. For each render batch below, run \`selfie pull --remote ${remote} <batch>\` to bring it here, then \`selfie review <batch>\`, which gives each story's images as files with their hashes. Each note names the image it's about by its hash. When you've acted on them, push, so Selfie renders the change.`;
  const batches = [...new Set(notes.map(({ batchId }) => batchId))];
  const bodies = batches.flatMap((batchId) => [
    `Render batch ${batchId}:`,
    ...notes
      .filter((note) => note.batchId === batchId)
      .map(({ id, story, imageHash, box, text }) => `Note ${id}, on ${story}${imageHash === null ? ", which has no image" : `, image ${imageHash}`}${box === null ? "" : `, in the box ${describeBox(box)}`}:\n${text}`),
  ]);
  return [header, ...bodies].join("\n\n");
}

/** This browser's notes for this project, kept in step with its other tabs. */
export function useBrowserFeedback(): FeedbackState {
  const [notes, setNotes] = useState<readonly Note[]>(readNotes);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const reread = (event: StorageEvent) => {
      if (event.key === storageKey()) setNotes(readNotes());
    };
    window.addEventListener("storage", reread);
    return () => window.removeEventListener("storage", reread);
  }, []);

  const change = (next: (notes: readonly Note[]) => readonly Note[]): boolean => {
    const changed = next(readNotes());
    const kept = writeNotes(changed);
    setFailed(!kept);
    if (kept) setNotes(changed);
    return kept;
  };

  const view: FeedbackView = { folder: "", notes, agentWaiting: false, latestBatchId: null };

  return {
    view,
    error: failed ? STORAGE_REFUSED : null,
    clearError: useCallback(() => setFailed(false), []),
    add: async (note: NewNote) => change((all) => [...all, { ...note, id: Math.max(0, ...all.map(({ id }) => id)) + 1, author: "", at: Date.now() }]),
    remove: async (id) => void change((all) => all.filter((note) => note.id !== id)),
    // Nothing waits for these in the cloud, so they're only ever copied.
    send: async (via, pending) => (via === "copy" ? textForAgentFromBrowser(pending, BASE.slice(1), window.location.origin) : null),
  };
}
