// Which note someone's pointing at, wherever it's listed or drawn, so its box on the image and its row in a list show
// together. One for the page, since a list and an image are far apart in it, and a click flashes it across a move.
import { useSyncExternalStore } from "react";

let hovered: number | null = null;
let flashing: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function point(id: number | null): void {
  if (hovered === id) return;
  hovered = id;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useHoveredNote = (): number | null => useSyncExternalStore(subscribe, () => hovered);

/** What a note's row or chip takes, to point at it while hovered. Leaving one that's flashing lets the flash finish. */
export const pointsAt = (id: number) => ({
  onMouseEnter: () => {
    clearTimeout(flashing);
    flashing = undefined;
    point(id);
  },
  onMouseLeave: () => {
    if (flashing === undefined) point(null);
  },
});

/** Points at a note for a moment, as on going to its story, where its box should catch the eye. */
export function flashNote(id: number): void {
  clearTimeout(flashing);
  point(id);
  flashing = setTimeout(() => {
    flashing = undefined;
    point(null);
  }, 1600);
}
