// Decisions that didn't go through, which every page says, since approving moves on before its answer, and by
// then someone may be on another story, another batch's, or a list. See docs/specs/ui.md -> Screens.
import { useSyncExternalStore } from "react";
import type { DecisionKind } from "../shared/api.ts";
import type { RequestError } from "./api.ts";

export interface Unrecorded {
  readonly batchId: string;
  readonly decision: DecisionKind;
  readonly stories: readonly string[];
  readonly error: RequestError;
}

let held: readonly Unrecorded[] = [];
const listeners = new Set<() => void>();

const hold = (next: readonly Unrecorded[]) => {
  held = next;
  for (const listener of listeners) listener();
};

/** Says that a decision didn't go through, until it's dismissed or made again. */
export const missed = (failure: Unrecorded) => hold([...held, failure]);

/** A decision went through, which answers any that didn't on no stories but these. */
export function recorded(batchId: string, stories: readonly string[]): void {
  const done = new Set(stories);
  const left = held.filter((failure) => failure.batchId !== batchId || !failure.stories.every((story) => done.has(story)));
  if (left.length !== held.length) hold(left);
}

export const dismiss = (failure: Unrecorded) => hold(held.filter((candidate) => candidate !== failure));

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** What hasn't gone through, oldest first. */
export const unrecorded = (): readonly Unrecorded[] => held;

export const useUnrecorded = (): readonly Unrecorded[] => useSyncExternalStore(subscribe, unrecorded);
