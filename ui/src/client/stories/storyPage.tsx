// What the stories of a story's page share.
import { useState } from "react";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import type { ApprovedRow, Note, BatchView, OpenPullRequest, RenderRow, SinceBaseView } from "../../shared/api.ts";
import type { FeedbackState } from "../keptNotes.ts";
import type { Crosscut } from "../../shared/crosscuts.ts";
import { DetailScreen } from "../DetailScreen.tsx";
import { crosscutsOf, feedbackOf, NO_READ_ERRORS, note, rows, stateOf, viewOf } from "./fixtures.ts";
import { BatchFrame } from "./BatchFrame.tsx";
import { nextId, rejectedStories } from "../../shared/notes.ts";
import { RejectedContext } from "../rejected.ts";
import type { BatchState } from "../hooks.ts";
import type { Unrecorded } from "../unrecorded.ts";
import { ShownUnrecorded } from "./ShownUnrecorded.tsx";

/** Writes in the rejection window as React reads it: user-event's typing shows in the box in these stories, but never reaches React's state. */
export const writeIn = (rejectionWindow: HTMLElement, text: string) => fireEvent.change(within(rejectionWindow).getByRole("textbox"), { target: { value: text } });

export interface StoryPageArgs {
  readonly row: RenderRow;
  readonly others?: readonly RenderRow[];
  readonly view?: BatchView;
  readonly notes?: readonly Note[];
  /** What keeps a note, for a story that checks what one holds. */
  readonly add?: FeedbackState["add"];
  readonly accepted?: ReadonlySet<string>;
  /** The crosscuts offered on the batch. */
  readonly offers?: readonly Crosscut[];
  /** What's approved since this batch's base, and that it's being looked at. */
  readonly approvedEarlier?: readonly ApprovedRow[];
  /** What's changed since this batch's base, and that it's being looked at, with `row` among its rows. */
  readonly sinceBase?: SinceBaseView;
  /** Why what's read apart from the batch couldn't be. */
  readonly readErrors?: Partial<BatchState["readErrors"]>;
  /** The list it's in, if not every difference. */
  readonly search?: string;
  /** In the cloud, the batch's branch's open pull request. */
  readonly pullRequest?: OpenPullRequest;
  /** What the batch's state does differently, as deciding does while its answer is on its way. */
  readonly state?: Partial<BatchState>;
  /** Decisions that didn't go through, which every page says. */
  readonly unrecorded?: readonly Unrecorded[];
}

export function StoryPage({ row, others = [], view, notes: written = [], add, accepted, offers, approvedEarlier, sinceBase, readErrors, search: asked, pullRequest, state: overrides, unrecorded = [] }: StoryPageArgs) {
  // A note saved here is kept while the story's up, as a page keeps one, so what it changes on the page shows,
  // unless the story keeps notes itself to check what one holds.
  const [notes, setNotes] = useState(written);
  const feedback = feedbackOf(notes, {
    add:
      add ??
      (async (added) => {
        setNotes((all) => [...all, note(nextId(all), added)]);
      }),
  });
  const shown = view ?? viewOf(approvedEarlier === undefined && sinceBase === undefined ? [row, ...others] : others);
  const state = stateOf(shown, {
    ...(approvedEarlier === undefined ? {} : { approvedSince: { base: null, rows: approvedEarlier } }),
    ...(sinceBase === undefined ? {} : { sinceBase }),
    readErrors: { ...NO_READ_ERRORS, ...readErrors },
    ...overrides,
  });
  const search = asked ?? (approvedEarlier !== undefined ? "?show=approved-earlier" : sinceBase !== undefined ? "?show=since-base" : "");
  // As the page works it out, from the notes and the rows.
  return (
    <RejectedContext.Provider value={rejectedStories(notes, shown.rows)}>
      <BatchFrame view={shown} state={state} story={row.story} search={search} pullRequest={pullRequest}>
        {(navigation) => navigation !== null && <DetailScreen state={state} view={shown} story={row.story} search={search} feedback={feedback} navigation={navigation} pullRequest={pullRequest ?? null} crosscuts={crosscutsOf({ ...(accepted === undefined ? {} : { accepted }), ...(offers === undefined ? {} : { offers }) })} />}
      </BatchFrame>
      <ShownUnrecorded failures={unrecorded} />
    </RejectedContext.Provider>
  );
}

/**
 * A task later, which is when React has rendered a pointer's move: it leaves those for a task of their own, where a
 * click's or a key's is rendered before `fireEvent` returns.
 */
export const moveRendered = () => new Promise<void>((resolve) => setTimeout(resolve));

export const press = (...keys: readonly string[]) => async () => {
  for (const key of keys) await userEvent.keyboard(key);
};

/** Stacking centers, and outlines are drawn, once every image has a size, so nothing's settled until then. */
export const stackedImagesLoaded = (canvasElement: HTMLElement) =>
  waitFor(() => {
    for (const image of canvasElement.querySelectorAll<HTMLElement>(".selfie-layer")) expect(image.style.width).not.toBe("");
  });

export const SEVERAL = rows.several("pages-home--rearranged");
export const BUTTON = rows.changed("components-button--primary");
export const NEIGHBORS = [rows.fresh("components-badge--new"), rows.tall("pages-settings--account")];
