import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import type { BatchView, OpenPullRequest } from "../shared/api.ts";
import type { BatchState } from "./hooks.ts";
import { ShownUnrecorded } from "./stories/ShownUnrecorded.tsx";
import type { Unrecorded } from "./unrecorded.ts";
import { BatchFrame } from "./stories/BatchFrame.tsx";
import { BatchScreen } from "./BatchScreen.tsx";
import type { CrosscutState } from "./crosscuts.ts";
import { RejectedContext } from "./rejected.ts";
import { approved, crosscutFrom, crosscutsOf, failure, NO_READ_ERRORS, OTHER_BATCH_ID, PULL_REQUEST, rows, batchOf, stateOf, viewOf, undone } from "./stories/fixtures.ts";

interface Args {
  readonly view: BatchView;
  readonly state?: Partial<BatchState>;
  readonly search?: string;
  readonly crosscuts?: CrosscutState;
  readonly pullRequest?: OpenPullRequest;
  /** Stories with a rejection on their image, as the page works out from its notes. */
  readonly rejected?: readonly string[];
  /** Decisions that didn't go through, which every page says. */
  readonly unrecorded?: readonly Unrecorded[];
}

function Screen({ view, state, search = "", crosscuts = crosscutsOf(), pullRequest, rejected = [], unrecorded = [] }: Args) {
  const returningFrom = useRef<string | null>(null);
  // Held here, as the page holds it, so going through a crosscut works.
  const [lookingThrough, lookThrough] = useState<string | null>(null);
  const shown = stateOf(view, state);
  return (
    <RejectedContext.Provider value={new Set(rejected)}>
      <BatchFrame view={view} state={shown} search={search} pullRequest={pullRequest}>
        {() => <BatchScreen state={shown} view={view} search={search} returningFrom={returningFrom} crosscuts={{ ...crosscuts, lookingThrough, lookThrough }} pullRequest={pullRequest ?? null} />}
      </BatchFrame>
      <ShownUnrecorded failures={unrecorded} />
    </RejectedContext.Provider>
  );
}

const meta = { title: "Pages/Batch", component: Screen } satisfies Meta<typeof Screen>;
export default meta;
type Story = StoryObj<typeof meta>;

const SOME_CHANGES = [
  rows.changed("components-button--primary"),
  rows.tall("pages-settings--account"),
  rows.taller("components-list--with-new-row"),
  rows.fresh("components-badge--new"),
];

export const NothingDiffers: Story = { args: { view: viewOf([], { unchanged: 541 }) } };
export const FirstBatchAllNew: Story = {
  args: {
    view: viewOf(
      ["a--one", "a--two", "a--three", "b--one", "b--two"].map((story) => rows.fresh(story)),
      { unchanged: 0 },
    ),
  },
};
export const MovedAndSpacingOnly: Story = {
  args: { view: viewOf([rows.spaced("pages-home--with-more-space"), rows.moved("pages-home--indented"), rows.changed("components-button--primary")]), search: "?show=layout" },
};
export const ChangesUndecided: Story = { args: { view: viewOf(SOME_CHANGES) } };
export const SomeDecided: Story = {
  args: {
    view: viewOf([
      rows.changed("components-button--primary", approved()),
      rows.tall("pages-settings--account", undone("reviewer@example.com")),
      rows.taller("components-list--with-new-row"),
      rows.fresh("components-badge--new", approved("agent@example.com")),
    ]),
  },
};
export const AllApprovedInTheCloud: Story = {
  args: { view: viewOf([rows.changed("components-button--primary", approved()), rows.fresh("components-badge--new", approved())]), pullRequest: PULL_REQUEST },
};
export const FailedAndRemoved: Story = {
  args: {
    view: viewOf([
      rows.failed("components-dialog--open"),
      rows.changed("components-button--primary"),
      rows.removed("components-legacy--old"),
    ]),
  },
};
export const PlayErrors: Story = {
  args: {
    view: viewOf([
      rows.playFailed("components-menu--opens"),
      rows.playFailed("components-tooltip--hover"),
    ]),
  },
};
export const SomeRejected: Story = { args: { view: viewOf(SOME_CHANGES), rejected: ["pages-settings--account"] } };
export const RecordedDirty: Story = { args: { view: viewOf(SOME_CHANGES, { batch: { dirty: true } }) } };
export const ReusedPixels: Story = { args: { view: viewOf(SOME_CHANGES, { batch: { reusedFromBatch: OTHER_BATCH_ID } }) } };
export const Filtered: Story = {
  args: {
    view: viewOf(SOME_CHANGES, {
      batch: { storyFilter: { patterns: ["components-*", "nope--*"], unmatched: ["nope--*"] } },
    }),
  },
};
export const ShowingOnlyWhatChanged: Story = { args: { view: viewOf(SOME_CHANGES), search: "?show=changed" } };
export const NewerBatchExists: Story = {
  args: {
    view: viewOf(SOME_CHANGES, {
      siblings: [
        { id: OTHER_BATCH_ID, startedAt: batchOf().startedAt + 3_600_000, status: "complete", dirty: false },
        { id: batchOf().id, startedAt: batchOf().startedAt, status: "complete", dirty: false },
      ],
    }),
  },
};
export const ApprovingAllDidntGoThrough: Story = {
  args: {
    view: viewOf(SOME_CHANGES),
    unrecorded: [{ batchId: batchOf().id, decision: "approved", stories: SOME_CHANGES.map(({ story }) => story), error: failure("stale-decision", "These images changed since this page read them, so nothing was decided.") }],
  },
};
export const Dark: Story = { args: { view: viewOf(SOME_CHANGES) }, parameters: { colorMode: "night" } };
export const ScaledBatch: Story = {
  args: { view: viewOf([rows.double("components-button--primary")], { batch: { scale: 2 } }) },
};
export const ConfirmApproveAll: Story = {
  args: {
    view: viewOf([
      rows.changed("components-button--primary"),
      rows.fresh("components-badge--new", approved()),
      rows.tall("pages-settings--account"),
    ]),
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: /^Approve all/ }));
  },
};
export const EverythingApproved: Story = {
  args: { view: viewOf([rows.changed("components-button--primary", approved()), rows.fresh("components-badge--new", approved())]) },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole("button", { name: /^Approve all/ })).toBeNull();
  },
};

const AFFECTED = ["components-button--primary", "pages-settings--account", "components-list--with-new-row"];
const OFFERS = [crosscutFrom("taller-golden", [...AFFECTED, "pages-home--rearranged"]), crosscutFrom("changed-golden", AFFECTED), crosscutFrom("spaced-golden", AFFECTED.slice(0, 2))];
const APPROVED_EARLIER = { base: batchOf({ id: OTHER_BATCH_ID, branch: "main" }), rows: [{ ...rows.changed("components-button--primary", approved()), approvedIn: OTHER_BATCH_ID }, { ...rows.fresh("pages-home--new", approved()), approvedIn: OTHER_BATCH_ID }] };
export const ChangesApprovedEarlier: Story = { args: { view: viewOf([]), state: { approvedSince: APPROVED_EARLIER } } };
export const ChangesApprovedEarlierListed: Story = { args: { view: viewOf([]), state: { approvedSince: APPROVED_EARLIER }, search: "?show=approved-earlier" } };
export const LookingForRepeatedChanges: Story = { args: { view: viewOf(SOME_CHANGES), crosscuts: crosscutsOf({ progress: 40 }) } };
export const RepeatedChanges: Story = { args: { view: viewOf(SOME_CHANGES), crosscuts: crosscutsOf({ offers: OFFERS }) } };
export const RepeatedChangesNotAllLookedAt: Story = { args: { view: viewOf(SOME_CHANGES), crosscuts: crosscutsOf({ offers: OFFERS.slice(1), missed: 34 }) } };
export const LookingThroughACrosscut: Story = {
  args: { view: viewOf(SOME_CHANGES), crosscuts: crosscutsOf({ offers: OFFERS }) },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getAllByRole("button", { name: "Look through 3 snapshots" })[0]!);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Next" }));
    await expect(within(canvasElement).getByText("2 of 3")).toBeVisible();
  },
};
export const ACrosscutThatGrew: Story = {
  args: { view: viewOf(SOME_CHANGES), crosscuts: crosscutsOf({ offers: [crosscutFrom("changed-golden", [...AFFECTED, "pages-home--rearranged"], ["pages-home--rearranged"])] }) },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Previous" }));
    await expect(within(canvasElement).getByText("Not the same pixels: within a level of them in every channel")).toBeVisible();
  },
};
/** Accepting one that leaves nothing different in two images approves them, without asking again. */
export const AcceptingACrosscutThatFinishesImages: Story = {
  args: { view: viewOf(SOME_CHANGES), crosscuts: crosscutsOf({ offers: OFFERS, finishes: () => [rows.changed(AFFECTED[0]!), rows.changed(AFFECTED[1]!)] }) },
  play: async ({ canvasElement, args }) => {
    const [first] = within(canvasElement).getAllByRole("button", { name: "Accept this crosscut to all affected snapshots" });
    await userEvent.click(first!);
    await expect(within(document.body).queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(args.crosscuts!.accept).toHaveBeenCalledWith(OFFERS[0]));
  },
};
/** One whose approval didn't go through isn't accepted, so it's there to accept again. */
export const ACrosscutWhoseApprovalFailed: Story = {
  args: {
    view: viewOf(SOME_CHANGES),
    crosscuts: crosscutsOf({ offers: OFFERS, finishes: () => [rows.changed(AFFECTED[0]!), rows.changed(AFFECTED[1]!)] }),
    state: { decide: fn(async () => false) },
  },
  play: async ({ canvasElement, args }) => {
    const [first] = within(canvasElement).getAllByRole("button", { name: "Accept this crosscut to all affected snapshots" });
    await userEvent.click(first!);
    await waitFor(() => expect(args.state!.decide).toHaveBeenCalledOnce());
    await expect(args.crosscuts!.accept).not.toHaveBeenCalled();
  },
};
export const AcceptedCrosscuts: Story = {
  args: { view: viewOf(SOME_CHANGES), crosscuts: crosscutsOf({ offers: OFFERS.slice(1), taken: OFFERS.slice(0, 1) }) },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByText(/1 crosscut accepted in this browser/));
  },
};

// Every crosscut is accepted, and what's left is a story at a time.
export const AllCrosscutsAccepted: Story = {
  args: { view: viewOf(SOME_CHANGES), crosscuts: crosscutsOf({ taken: OFFERS.slice(0, 1) }) },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/^Every crosscut is accepted/)).toBeVisible();
  },
};

// The base has its own changes nobody approved, which every branch from it inherits.
const BASE = batchOf({ id: OTHER_BATCH_ID, branch: "main", gitSha: "157c71787d1b9f2a3c4d5e6f708192a3b4c5d6e7" });
const INHERITED = [rows.changed("components-button--primary"), rows.fresh("components-badge--new"), rows.tall("pages-settings--account")];
const OWN = rows.taller("components-list--with-new-row");
const sinceBase = (...changed: readonly ReturnType<typeof rows.changed>[]) => ({ base: BASE, rows: changed.map((row) => ({ ...row, goldenBatchId: OTHER_BATCH_ID, approvedIn: null })) });
export const InheritedFromBase: Story = { args: { view: viewOf(INHERITED), state: { sinceBase: sinceBase() } } };
export const ChangedSinceBase: Story = {
  args: { view: viewOf([...INHERITED, OWN]), state: { sinceBase: { base: BASE, rows: [...sinceBase(OWN).rows, { ...rows.spaced("pages-home--with-more-space", approved()), goldenBatchId: OTHER_BATCH_ID, approvedIn: OTHER_BATCH_ID }] } } },
};
export const ChangedSinceBaseListed: Story = { ...ChangedSinceBase, args: { ...ChangedSinceBase.args, search: "?show=since-base" } };
// What changed since the base is read apart from the batch, so it can fail when the batch didn't.
export const ChangedSinceBaseNotRead: Story = {
  args: { view: viewOf(SOME_CHANGES), state: { readErrors: { ...NO_READ_ERRORS, sinceBase: failure("bad-response", "The server answered 503.") } }, search: "?show=since-base" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Some of this batch didn't load")).toBeVisible();
    await expect(canvas.getByText("The server answered 503.")).toBeVisible();
    await expect(canvas.getByText(/These stories couldn't be read\./)).toBeVisible();
    expect(canvas.queryByText(/Reading these stories/)).toBeNull();
    expect(canvas.queryByText("That didn't happen")).toBeNull();
  },
};
export const NoBase: Story = { args: { view: viewOf(SOME_CHANGES), state: { sinceBase: { base: null, rows: [] } }, search: "?show=since-base" } };
