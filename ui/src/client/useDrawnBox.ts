// Drawing a box on a stacked image, for a note to be about.
import { useRef, useState, type PointerEvent } from "react";
import type { BoundingBox } from "../shared/api.ts";

type Point = { readonly x: number; readonly y: number };

/** Less than this is a click, or a slip. */
const MIN_DRAWN_PIXELS = 4;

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
export function useDrawnBox({
  story,
  cssPixels,
  size,
  onDrawn,
}: {
  readonly story: string;
  readonly cssPixels: number;
  readonly size: { readonly width: number; readonly height: number } | undefined;
  readonly onDrawn: () => void;
}) {
  const [drawnOn, setDrawnOn] = useState<{ readonly story: string; readonly box: BoundingBox } | null>(null);
  // Where the one pointer drawing it went down, so a second finger put down meanwhile neither restarts the box nor ends
  // it. Only a second finger is refused: a lone press always starts a box, even if the last one's end never came, as
  // when a key takes the image away with the button still down. The story it went down on is kept too, since the stack
  // holding the pointer outlives a key that moves to the next story, and a drag carried on there draws nothing on it.
  const from = useRef<(Point & { readonly pointer: number; readonly story: string }) | null>(null);
  const drawn = drawnOn?.story === story ? drawnOn.box : null;

  const pointOn = (event: PointerEvent<HTMLElement>): Point => {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - left) / cssPixels, y: (event.clientY - top) / cssPixels };
  };

  return {
    drawn,
    clear: () => setDrawnOn(null),
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        // A hunk's outline is for selecting it.
        if ((from.current !== null && !event.isPrimary) || event.button !== 0 || (event.target as Element).closest(".selfie-hunk") !== null) return;
        from.current = { ...pointOn(event), pointer: event.pointerId, story };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        if (from.current?.pointer !== event.pointerId || from.current.story !== story || size === undefined) return;
        setDrawnOn({ story, box: boxBetween(from.current, pointOn(event), size) });
      },
      onPointerUp: (event: PointerEvent<HTMLElement>) => {
        const start = from.current;
        if (start?.pointer !== event.pointerId) return;
        from.current = null;
        if (start.story !== story) return;
        // Decided by where the pointer is lifted, since React renders the last move a task later, so `drawn` can be
        // behind a quick release.
        const box = size === undefined ? null : boxBetween(start, pointOn(event), size);
        if (box !== null && Math.max(box.width, box.height) * cssPixels >= MIN_DRAWN_PIXELS) {
          setDrawnOn({ story, box });
          onDrawn();
        } else setDrawnOn(null);
      },
      // The browser took the pointer away, so there's no up to wait for, and what was half drawn isn't a box.
      onPointerCancel: (event: PointerEvent<HTMLElement>) => {
        const start = from.current;
        if (start?.pointer !== event.pointerId) return;
        from.current = null;
        if (start.story === story) setDrawnOn(null);
      },
    },
  };
}
