// Which note someone's pointing at, wherever it's listed or drawn, so its box on the image and its row in a list show
// together. One for the page, since a list and an image are far apart in it, and a click flashes it across a move.
import { useSyncExternalStore, type ReactNode } from "react";

let hovered: number | null = null;
let flashing: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const flashListeners = new Set<(id: number) => void>();

function point(id: number | null): void {
  if (hovered === id) return;
  hovered = id;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Whether one of these notes is pointed at, which only changes, and redraws, as it starts or stops being. */
export const useIsPointedAt = (ids: readonly number[]): boolean => useSyncExternalStore(subscribe, () => hovered !== null && ids.includes(hovered));

/** What a note's row or chip takes, to point at it while hovered. Leaving one that's flashing lets the flash finish. */
const pointsAt = (id: number) => ({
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
  for (const listener of flashListeners) listener(id);
  flashing = setTimeout(() => {
    flashing = undefined;
    point(null);
  }, 1600);
}

/** Hears each note flashed, as an image shown one layer at a time does, to show the layer its box is on. */
export function onFlash(listener: (id: number) => void): () => void {
  flashListeners.add(listener);
  return () => flashListeners.delete(listener);
}

/** A note's name on the image, which is what its tag in a list says, so one can be found from the other. */
export const NoteChip = ({ id }: { readonly id: number }) => (
  <span className="selfie-note-chip" {...pointsAt(id)}>
    Note {id}
  </span>
);

/** A note's row in a list, which points at its box while hovered, and shows when its box or chip is. */
export function NoteRow({ id, onClick, children }: { readonly id: number; readonly onClick?: () => void; readonly children: ReactNode }) {
  return (
    <li data-hovered={useIsPointedAt([id]) || undefined} {...pointsAt(id)} onClick={onClick}>
      <span className="selfie-note-tag">Note {id}</span>
      {children}
    </li>
  );
}
