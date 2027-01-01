// Approvals on their way, whichever batch they're on. Approving a story moves on before its answer, so until that's in
// what this page reads, the story reads as approved: in the strip, in the list, and to what goes to the next undecided.
// One that doesn't go through reads as undecided again, which `unrecorded.ts` says why.
import { useMemo, useSyncExternalStore } from "react";
import { isUndecided } from "selfie-store";
import type { BatchView, ListedStory, RenderRow } from "../shared/api.ts";

interface Held {
  /** When it was approved, in milliseconds since the epoch. */
  readonly at: number;
  readonly times: number;
}

let held: ReadonlyMap<string, Held> = new Map();
const listeners = new Set<() => void>();
const keyOf = (batchId: string, story: string) => `${batchId}/${story}`;

const hold = (key: string, next: Held | null) => {
  const changed = new Map(held);
  if (next === null) changed.delete(key);
  else changed.set(key, next);
  held = changed;
  for (const listener of listeners) listener();
};

/** Has a story read as approved until what this returns is called, and if it's approved twice, until both are. */
export function approving(batchId: string, story: string): () => void {
  const key = keyOf(batchId, story);
  hold(key, { at: Date.now(), times: (held.get(key)?.times ?? 0) + 1 });
  return () => {
    const { at, times } = held.get(key)!;
    hold(key, times === 1 ? null : { at, times: times - 1 });
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** This render with an approval of it that's on its way, or itself if there's none. */
function approvedIn<Render extends Pick<RenderRow, "state" | "decision">>(onTheirWay: typeof held, batchId: string, story: string, render: Render): Render {
  const approval = onTheirWay.get(keyOf(batchId, story));
  return approval === undefined || !isUndecided(render) ? render : { ...render, decision: { decision: "approved", actor: "you", at: approval.at } };
}

/** The rows with each approval on its way. What the batch counts and says blocks it stay as the server last said. */
export const withApprovals = (view: BatchView, onTheirWay = held): BatchView =>
  onTheirWay.size === 0 ? view : { ...view, rows: view.rows.map((row) => approvedIn(onTheirWay, view.batch.id, row.story, row)) };

export const listWithApprovals = (stories: readonly ListedStory[], onTheirWay = held): readonly ListedStory[] =>
  onTheirWay.size === 0
    ? stories
    : stories.map((entry) => {
        const render = entry.render === null ? null : approvedIn(onTheirWay, entry.render.batchId, entry.story, entry.render);
        return render === entry.render ? entry : { ...entry, render };
      });

/** What this makes of what the page read, as approvals come and go. */
export function useWithApprovals<View>(view: View | null, apply: (view: View, onTheirWay: typeof held) => View): View | null {
  const onTheirWay = useSyncExternalStore(subscribe, () => held);
  return useMemo(() => (view === null ? null : apply(view, onTheirWay)), [view, apply, onTheirWay]);
}
