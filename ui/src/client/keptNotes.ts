// Notes, kept for the page as anything else it keeps is (./kept.ts), and handed to an agent by copy and paste: see
// docs/specs/feedback.md -> The shelf.
import { useCallback, useMemo, useState } from "react";
import { isImageHash } from "selfie-store";
import { describeLiveReport } from "../shared/live-story.ts";
import { SELFIE } from "../shared/command.ts";
import type { BoundingBox, LiveNote, NewNote, Note, NoteBase } from "../shared/api.ts";
import { adding, describeNote, nextId, notesKey, notesOf, removing, type NotesPlace } from "../shared/notes.ts";
import { plural } from "../shared/plural.ts";
import type { RequestError } from "./api.ts";
import { FOLDER, isHosted, SCOPE } from "./base.ts";
import { kept, useKept, useUnkept } from "./kept.ts";
import { boxBetween } from "./useDrawnBox.ts";

/** What the shelf needs of the notes it lists. */
export interface ShelfNotes<N extends NoteBase> {
  /** Every note this page keeps, oldest first. */
  readonly notes: readonly N[];
  /** Why the last change wasn't kept, though the page has it. */
  readonly error: RequestError | null;
  readonly clearError: () => void;
  readonly remove: (note: N) => Promise<void>;
  /** What to paste into an agent for these notes, the ones this page lists as pending. */
  readonly textFor: (pending: readonly N[]) => string;
}

export interface FeedbackState extends ShelfNotes<Note> {
  readonly add: (note: NewNote) => Promise<void>;
}

/** `--box` for a box an image command can take, or nothing. */
export function cropOf(box: BoundingBox | null): string {
  const coords = box === null ? [] : [box.x, box.y, box.width, box.height];
  return box !== null && coords.every((n) => Number.isSafeInteger(n) && n >= 0) && box.width > 0 && box.height > 0 ? ` --box ${coords.join(",")}` : "";
}

/** A live note's box in the pixels of its capture, which is at the screen's density rather than the story's. */
export function boxOnCapture({ box, viewport }: Pick<LiveNote, "box" | "viewport">, capture: NonNullable<LiveNote["capture"]>): BoundingBox | null {
  if (box === null) return null;
  const across = capture.width / viewport.width;
  const down = capture.height / viewport.height;
  return boxBetween({ x: box.x * across, y: box.y * down }, { x: (box.x + box.width) * across, y: (box.y + box.height) * down }, capture);
}

/** The command that opens a live note's capture at its box, or null with no capture. */
export function captureCommand(live: Pick<LiveNote, "box" | "viewport" | "capture">): string | null {
  const { capture } = live;
  return capture === null || !isImageHash(capture.hash) ? null : `${SELFIE} image ${capture.hash}${cropOf(boxOnCapture(live, capture))}`;
}

/** An image may be unchanged, or the reference may have changed since the note was written.
 * Give the agent the exact image independently of what a fresh comparison would export. */
function noteForAgent(note: Note, remote: string | null): string {
  const { imageHash, box, live } = note;
  const text = describeNote(note);
  const from = remote === null ? "" : ` --remote ${remote}`;
  const image = imageHash === null || !isImageHash(imageHash) ? null : `${SELFIE} image ${imageHash}${cropOf(box)}${from}`;
  if (live === undefined) return image === null ? text : `${text}\nOpen the image with \`${image}\`.`;
  // A capture is only ever kept on the machine it was written on, so it's never pulled from anywhere.
  const shot = captureCommand(live);
  const opens = [image === null ? null : `the image it's beside with \`${image}\``, shot === null ? null : `what they saw live with \`${shot}\``].filter((open) => open !== null);
  return [
    text,
    opens.length === 0 ? null : `Open ${opens.join(", and ")}.`,
    shot === null ? "There's no capture of what they saw live." : null,
    live.report === null ? "The live story's page said nothing of it." : describeLiveReport(live.report, live.box),
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export function textForAgent(notes: readonly Note[], { folder, remote }: { readonly folder: string; readonly remote: string | null }): string {
  const count = plural(notes.length, "note");
  const [about, review, after] =
    remote === null
      ? [`the Storybook stories in the folder \`${folder}\`, as ${count}, written in Selfie's review`, `run \`${SELFIE} review <batch>\` there`, `in a trusted checkout run \`${SELFIE} render --build\` to show the changes`]
      : [`Storybook stories of ${folder}, as ${count}, written in Selfie's review in the cloud`, `run \`${SELFIE} pull --remote ${remote} <batch>\` and then \`${SELFIE} review <batch>\``, "Selfie will render the changes on the next push"];
  const header = `Feedback on ${about}. For each batch below, ${review} for differences and failures. Each image command exports a PNG of the image as seen and any selected area. When you've acted on the notes, ${after}.`;
  const batches = [...new Set(notes.map(({ batchId }) => batchId))];
  const bodies = batches.flatMap((batchId) => [`Render batch ${batchId}:`, ...notes.filter((note) => note.batchId === batchId).map((note) => noteForAgent(note, remote))]);
  return [header, ...bodies].join("\n\n");
}

/** The notes kept for this place, the same in all its tabs, and none, keeping nothing, until the place is known. */
export function useFeedback(place: NotesPlace | null): FeedbackState {
  const key = place === null ? null : notesKey(SCOPE, place);
  const text = useKept(key);
  const notes = useMemo(() => notesOf(text), [text]);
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
    textFor: (pending) => textForAgent(pending, { folder: FOLDER, remote: isHosted ? window.location.origin : null }),
  };
}
