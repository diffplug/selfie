// The boxes drawn over an image, or a live story, as shares of its size, so at any zoom.
import type { CSSProperties } from "react";
import type { BoundingBox, Note } from "../shared/api.ts";
import { NoteChip, useIsPointedAt } from "./hoveredNote.tsx";

import type { Size } from "./looking.ts";
export type { Size };

export const share = (part: number, whole: number) => `${(part / whole) * 100}%`;
export const placed = ({ x, y, width, height }: BoundingBox, size: Size) => ({
  left: share(x, size.width),
  top: share(y, size.height),
  width: share(width, size.width),
  height: share(height, size.height),
});

/** A box drawn around what these notes are about, or with none, a frame around the whole image, with their chips. */
function NoteBox({ ids, whole = false, style }: { readonly ids: readonly number[]; readonly whole?: boolean; readonly style?: CSSProperties | undefined }) {
  return (
    <div className="selfie-note-box" data-whole={whole || undefined} data-hovered={useIsPointedAt(ids) || undefined} style={style}>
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
 * `place` is where a box is if that's not a share of the image, in as many pieces as it's in, and `frame` where the whole image is.
 */
export function NoteBoxes({
  notes,
  drawn,
  size,
  place = (box) => [placed(box, size)],
  frame,
}: {
  readonly notes: readonly Note[];
  readonly drawn: BoundingBox | null;
  readonly size: Size;
  readonly place?: (box: BoundingBox) => readonly CSSProperties[];
  readonly frame?: CSSProperties;
}) {
  const whole = notes.filter(({ box }) => box === null).map(({ id }) => id);
  return (
    <div className="selfie-outlines" aria-hidden="true">
      {whole.length > 0 && <NoteBox ids={whole} whole style={frame} />}
      {notes.flatMap(({ id, box }) => (box === null ? [] : place(box).map((style, piece) => <NoteBox key={`${id} ${piece}`} ids={[id]} style={style} />)))}
      {drawn !== null && place(drawn).map((style, piece) => <div key={piece} className="selfie-note-box" data-drawing style={style} />)}
    </div>
  );
}
