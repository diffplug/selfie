// Drawing a box on an image, for a note to be about.
import { useRef, useState, type PointerEvent } from "react";
import type { BoundingBox } from "../shared/api.ts";

/** `column` is which of a folded page's it's in, which a drag stays in. */
export type Point = { readonly x: number; readonly y: number; readonly column?: number };

/** Less than this is a click, or a slip. */
const MIN_DRAWN_PIXELS = 4;
/** Whether a pointer's gone far enough from where it went down to be drawing, in CSS pixels. */
export const isDrag = (across: number, down: number) => Math.max(Math.abs(across), Math.abs(down)) >= MIN_DRAWN_PIXELS;

/** The whole pixels between two points, inside an image. */
export function boxBetween(from: Point, to: Point, size: { readonly width: number; readonly height: number }): BoundingBox {
  const x = Math.floor(Math.max(Math.min(from.x, to.x), 0));
  const y = Math.floor(Math.max(Math.min(from.y, to.y), 0));
  return {
    x,
    y,
    width: Math.ceil(Math.min(Math.max(from.x, to.x), size.width)) - x,
    height: Math.ceil(Math.min(Math.max(from.y, to.y), size.height)) - y,
  };
}

/** What's drawn on this story, which is forgotten on leaving it. `onDrawn` runs when a real box is finished. */
export function useDrawnBox<On = null>({
  story,
  cssPixels,
  size,
  onDrawn,
  pointOn = (event) => {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - left) / cssPixels, y: (event.clientY - top) / cssPixels };
  },
  drawingOn,
}: {
  readonly story: string;
  readonly cssPixels: number;
  readonly size: { readonly width: number; readonly height: number } | undefined;
  readonly onDrawn: () => void;
  /** Where on the image a pointer is, if the element isn't all of it, given where it went down. */
  readonly pointOn?: (event: PointerEvent<HTMLElement>, from: Point | null) => Point;
  /** Which image a pointer going down is on, or undefined for one that can't be drawn on. */
  readonly drawingOn?: (event: PointerEvent<HTMLElement>) => On | undefined;
}) {
  interface Drawn {
    readonly box: BoundingBox;
    readonly on: On | null;
  }
  const [drawnOn, setDrawnOn] = useState<(Drawn & { readonly story: string }) | null>(null);
  // Where the one pointer drawing it went down, so a second finger put down meanwhile neither restarts the box nor ends
  // it. Only a second finger is refused: a lone press always starts a box, even if the last one's end never came, as
  // when a key takes the image away with the button still down. The story it went down on is kept too, since the stack
  // holding the pointer outlives a key that moves to the next story, and a drag carried on there draws nothing on it.
  // So is the box drawn before it, which a click, too small to be a box, keeps for the note being written.
  const from = useRef<(Point & { readonly pointer: number; readonly story: string; readonly on: On | null; readonly kept: Drawn | null }) | null>(null);
  const drawn: Drawn | null = drawnOn?.story === story ? drawnOn : null;

  // What a drag left half drawn on the story it began on, which isn't a box, and would otherwise show on coming back.
  const forget = (on: string) => setDrawnOn((was) => (was?.story === on ? null : was));

  return {
    drawn: drawn?.box ?? null,
    drawnOn: drawn?.on ?? null,
    clear: () => setDrawnOn(null),
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        if ((from.current !== null && !event.isPrimary) || event.button !== 0) return;
        const on = drawingOn === undefined ? null : drawingOn(event);
        if (on === undefined) return;
        from.current = { ...pointOn(event, null), on, pointer: event.pointerId, story, kept: drawn };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        if (from.current?.pointer !== event.pointerId || from.current.story !== story || size === undefined) return;
        setDrawnOn({ story, on: from.current.on, box: boxBetween(from.current, pointOn(event, from.current), size) });
      },
      onPointerUp: (event: PointerEvent<HTMLElement>) => {
        const start = from.current;
        if (start?.pointer !== event.pointerId) return;
        from.current = null;
        if (start.story !== story) return forget(start.story);
        // Decided by where the pointer is lifted, since React renders the last move a task later, so `drawn` can be
        // behind a quick release.
        const end = pointOn(event, start);
        const lifted = size === undefined ? null : boxBetween(start, end, size);
        // By how far the pointer went, since the box is rounded out to whole pixels. One with nothing in it was off the image, or in a gap.
        const made = lifted !== null && lifted.width > 0 && lifted.height > 0 && isDrag((end.x - start.x) * cssPixels, (end.y - start.y) * cssPixels) ? { box: lifted, on: start.on } : start.kept;
        if (made !== null) {
          setDrawnOn({ ...made, story });
          onDrawn();
        } else setDrawnOn(null);
      },
      // The browser took the pointer away, so there's no up to wait for, and what was half drawn isn't a box.
      onPointerCancel: (event: PointerEvent<HTMLElement>) => {
        const start = from.current;
        if (start?.pointer !== event.pointerId) return;
        from.current = null;
        forget(start.story);
      },
    },
  };
}
