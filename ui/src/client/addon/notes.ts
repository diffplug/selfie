// The notes written in Storybook, kept in this browser, and the text an agent's given.
import { useMemo, useState } from "react";
import { isImageHash } from "selfie-store";
import { ADDON_CAPTURES, ADDON_TOKEN_HEADER, type StorybookNote } from "../../shared/addon.ts";
import { SELFIE } from "../../shared/command.ts";
import { describeBox } from "../../shared/hunks.ts";
import { describeLiveReport } from "../../shared/live-story.ts";
import { adding, nextId, removing } from "../../shared/notes.ts";
import { plural } from "../../shared/plural.ts";
import type { RequestError } from "../api.ts";
import { ADDON_SERVER, FOLDER, SCOPE } from "../base.ts";
import { kept, useKept, useUnkept } from "../kept.ts";
import { boxOnCapture, cropOf, type ShelfNotes } from "../keptNotes.ts";

// By project and folder, since two worktrees' Storybooks can take turns on one port, and so on one origin.
const KEY = `selfie:storybook-notes:${SCOPE}:${FOLDER}`;

function notesOf(text: string | null): readonly StorybookNote[] {
  try {
    const held = JSON.parse(text ?? "[]") as unknown;
    return Array.isArray(held) ? (held as StorybookNote[]) : [];
  } catch {
    return [];
  }
}

function noteForAgent({ id, story, text, live }: StorybookNote): string {
  const { viewport, box, capture, report, args, globals } = live;
  const shot = capture === null || !isImageHash(capture.hash) ? null : `${SELFIE} image ${capture.hash}${cropOf(boxOnCapture(live, capture))}`;
  return [
    `Note ${id}, on ${story} at ${viewport.width}×${viewport.height}${box === null ? "" : `, in the box ${describeBox(box)} of it`}:`,
    text,
    args === null ? null : `Controls were changed: ${args}`,
    globals === null ? null : `The toolbar was set: ${globals}`,
    shot === null ? "There's no capture of what they saw." : `Open what they saw with \`${shot}\`.`,
    report === null ? "The story's page said nothing of it." : describeLiveReport(report, box),
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export function textForAgent(notes: readonly StorybookNote[], folder: string): string {
  const header = `Feedback on the Storybook stories in the folder \`${folder}\`, as ${plural(notes.length, "note")}, written in the running Storybook with Selfie's addon. Each was written on the story as the working tree had it then, which may have changed since. Run each image command there: it exports a PNG of what the person saw, and of any area they selected. When you've acted on the notes, the running Storybook shows the changes.`;
  return [header, ...notes.map(noteForAgent)].join("\n\n");
}

export interface StorybookNotes extends ShelfNotes<StorybookNote> {
  readonly add: (note: Omit<StorybookNote, "id" | "at">) => Promise<void>;
  readonly removeAll: (notes: readonly StorybookNote[]) => Promise<void>;
}

export function useStorybookNotes(): StorybookNotes {
  const text = useKept(KEY);
  const notes = useMemo(() => notesOf(text), [text]);
  const [error, setError] = useState<RequestError | null>(null);
  const unkept = useUnkept(KEY);
  const change = async (next: (notes: readonly StorybookNote[]) => readonly StorybookNote[]) => setError(await kept.change(KEY, (now) => JSON.stringify(next(notesOf(now)))));
  return {
    notes,
    error: unkept ? error : null,
    clearError: () => setError(null),
    add: (note) => change(adding<StorybookNote>({ ...note, at: Date.now() }, nextId(notes))),
    remove: (note) => change(removing(note)),
    removeAll: (gone) => change((now) => gone.reduce((left, note) => removing(note)(left), now)),
    textFor: (pending) => textForAgent(pending, FOLDER),
  };
}

/** Keeps a capture in Selfie's store on this machine, through the addon's server, and gives its hash. */
export async function keepCapture(png: Blob): Promise<string> {
  const token = document.querySelector('meta[name="selfie-addon-token"]')?.getAttribute("content") ?? "";
  const response = await fetch(`${ADDON_SERVER}${ADDON_CAPTURES}`, { method: "POST", headers: { "Content-Type": "image/png", [ADDON_TOKEN_HEADER]: token }, body: png });
  const answer = (await response.json()) as { readonly imageHash?: string; readonly error?: string };
  if (!response.ok || answer.imageHash === undefined) throw new Error(answer.error ?? `The addon's server answered ${response.status}.`);
  return answer.imageHash;
}
