// The boxes drawn over an image, or a live story, as shares of its size, so at any zoom.
import type { CSSProperties } from "react";
import type { BoundingBox, Note } from "../shared/api.ts";
import { NoteChip, useIsPointedAt } from "./hoveredNote.tsx";

export type Size = { readonly width: number; readonly height: number };

export const share = (part: number, whole: number) => `${(part / whole) * 100}%`;
export const placed = ({ x, y, width, height }: BoundingBox, size: Size) => ({
  left: share(x, size.width),
  top: share(y, size.height),
  width: share(width, size.width),
  height: share(height, size.height),
});

/** A box drawn around what these notes are about, or with none, a frame around the whole image, with their chips. */
function NoteBox({ ids, style }: { readonly ids: readonly number[]; readonly style?: CSSProperties }) {
  return (
    <div className="selfie-note-box" data-whole={style === undefined || undefined} data-hovered={useIsPointedAt(ids) || undefined} style={style}>
      <span className="selfie-note-chips">
        {ids.map((id) => (
          <NoteChip key={id} id={id} />
        ))}
      </span>
    </div>
  );
}

/**
 * What's being said about this image: each note's box, and one frame around all of it for the notes on the whole
 * image. They're never in the way of clicking or drawing on it, but for their chips, which point at the note.
 */
export function NoteBoxes({ notes, drawn, size }: { notes: readonly Note[]; drawn: BoundingBox | null; size: Size }) {
  const whole = notes.filter(({ box }) => box === null).map(({ id }) => id);
  return (
    <div className="selfie-outlines" aria-hidden="true">
      {whole.length > 0 && <NoteBox ids={whole} />}
      {notes.map(({ id, box }) => box !== null && <NoteBox key={id} ids={[id]} style={placed(box, size)} />)}
      {drawn !== null && <div className="selfie-note-box" data-drawing style={placed(drawn, size)} />}
    </div>
  );
}
