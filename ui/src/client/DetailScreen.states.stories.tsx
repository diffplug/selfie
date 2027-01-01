import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { MIXED, rendered, rendering, view } from "./stories/everyStory.ts";
import { batchPath, storyPath } from "./router.tsx";
import { NOTHING_REJECTED } from "./rejected.ts";
import { navigationIn, rejectedIn, RenderedStory, StoriesLayout, UnrenderedStory } from "./StoriesScreen.tsx";
import { approved, BATCH_ID, batchOf, crosscutFrom, failure, feedbackOf, note, OTHER_BATCH_ID, PULL_REQUEST, rows, stateOf, viewOf, undone } from "./stories/fixtures.ts";
import { BUTTON, NEIGHBORS, StoryPage, moveRendered, press, stackedImagesLoaded } from "./stories/storyPage.tsx";

const meta = { title: "Pages/Story/States", component: StoryPage } satisfies Meta<typeof StoryPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const ADDED = rows.fresh("components-badge--new");
const REMOVED = rows.removed("components-legacy--old");

/** One image has nothing to compare it with, so nothing should offer to. */
const expectNoComparing = (canvasElement: HTMLElement) => {
  const canvas = within(canvasElement);
  expect(canvas.queryByLabelText("How to compare the images")).toBeNull();
  expect(canvas.queryByLabelText("Which image to show")).toBeNull();
  expect(canvas.queryByText("Side by side")).toBeNull();
  expect(canvas.queryByText("Stacked")).toBeNull();
};

// Someone came straight to a story whose change the batch offers to accept everywhere at once.
const IN_A_CROSSCUT = rows.changed("components-button--primary");
export const InAnOfferedCrosscut: Story = {
  args: { row: IN_A_CROSSCUT, others: [rows.changed("pages-settings--account")], offers: [crosscutFrom("changed-golden", [IN_A_CROSSCUT.story, "pages-settings--account", "components-list--with-new-row"])] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvas.getByText("A change here is in 2 other stories too")).toBeVisible();
    expect(canvas.getByRole("button", { name: "Look through it" })).toBeVisible();
  },
};

const APPROVED_EARLIER = { ...rows.changed("components-button--primary", approved()), approvedIn: OTHER_BATCH_ID };
export const ApprovedEarlier: Story = {
  args: { row: APPROVED_EARLIER, approvedEarlier: [APPROVED_EARLIER] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvas.getByRole("link", { name: "See it on the batch it was approved on" })).toBeVisible();
    expect(canvas.queryByRole("button", { name: /Approve/ })).toBeNull();
    expect(canvas.queryByRole("button", { name: "Undo approval" })).toBeNull();
  },
};

const BASE = batchOf({ id: OTHER_BATCH_ID, branch: "main", gitSha: "157c71787d1b9f2a3c4d5e6f708192a3b4c5d6e7" });
const OWN = rows.changed("components-button--primary");
const SINCE_BASE = { ...OWN, goldenBatchId: OTHER_BATCH_ID, approvedIn: null };
export const ChangedSinceBase: Story = {
  args: { row: SINCE_BASE, others: [OWN], sinceBase: { base: BASE, rows: [SINCE_BASE] } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvas.getByText(/Compared with what main rendered at/)).toBeVisible();
    // The batch has this very image to decide on, so a decision here goes to it.
    expect(canvas.getByRole("button", { name: /Approve/ })).toBeVisible();
  },
};
const SINCE_BASE_APPROVED = { ...rows.spaced("pages-home--with-more-space", approved()), goldenBatchId: OTHER_BATCH_ID, approvedIn: OTHER_BATCH_ID };
export const ChangedSinceBaseApprovedEarlier: Story = {
  args: { row: SINCE_BASE_APPROVED, others: [OWN], sinceBase: { base: BASE, rows: [SINCE_BASE, SINCE_BASE_APPROVED] } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    expect(canvas.getByRole("link", { name: "See it on the batch it was approved on" })).toBeVisible();
    expect(canvas.queryByRole("button", { name: /Approve/ })).toBeNull();
  },
};

// What changed since the base is read apart from the batch, so it can fail when the batch didn't.
export const ChangedSinceBaseNotRead: Story = {
  args: { row: OWN, search: "?show=since-base", readErrors: { sinceBase: failure("bad-response", "The server answered 503.") } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("heading", { name: "That didn't load" })).toBeVisible();
    await expect(canvas.getByText("The server answered 503.")).toBeVisible();
    expect(canvas.queryByText(/Finding this story/)).toBeNull();
    expect(canvas.queryByText("That didn't happen")).toBeNull();
  },
};

/** What's left after accepting crosscuts, scattered: deciding passes over what's approved and failed, and from the end goes around, where next only goes down the list. */
export const ApprovingGoesToTheNextUndecided: Story = {
  args: {
    row: rows.changed("m--here"),
    others: [rows.changed("a--approved", approved()), rows.changed("b--passed-over"), rows.changed("n--approved", approved()), rows.failed("o--failed")],
  },
  play: async () => {
    const asked = window.location.href;
    for (const [key, story] of [["a", "b--passed-over"], ["j", "n--approved"]] as const) {
      await userEvent.keyboard(key);
      await waitFor(() => expect(window.location.pathname).toBe(storyPath(BATCH_ID, story)));
      window.history.replaceState(null, "", asked);
    }
  },
};

export const AddedAtFit: Story = {
  args: { row: ADDED },
  play: async ({ canvasElement }) => {
    // Nothing here to flip, stack, or diff, so these change nothing, and zoom goes round to where it started.
    await press("f", "s", "d", "z", "z", "z", "z", "z", "z")();
    expectNoComparing(canvasElement);
    expect(canvasElement.querySelector(".selfie-pane figcaption")).toBeNull();
    expect(within(canvasElement).getByRole("button", { name: "Fit" })).toHaveAttribute("aria-pressed", "true");
  },
};
export const AddedZoomed: Story = {
  args: { row: ADDED },
  play: async ({ canvasElement }) => {
    await press("z", "z", "z")();
    await stackedImagesLoaded(canvasElement);
    expectNoComparing(canvasElement);
    expect(within(canvasElement).getByRole("button", { name: "2×" })).toHaveAttribute("aria-pressed", "true");
  },
};
export const AddedWithABoxOnIt: Story = {
  args: { row: ADDED, notes: [note(1, { story: ADDED.story, imageHash: ADDED.imageHash, box: { x: 32, y: 40, width: 160, height: 36 }, text: "Too quiet." })] },
  play: async ({ canvasElement }) => {
    await press("z")();
    await stackedImagesLoaded(canvasElement);
    expectNoComparing(canvasElement);
    expect(canvasElement.querySelector(".selfie-note-box")).not.toBeNull();
  },
};
export const AddedShortcuts: Story = { args: { row: ADDED }, play: press("?") };
export const Removed: Story = {
  args: { row: REMOVED },
  play: async ({ canvasElement }) => expectNoComparing(canvasElement),
};
export const Failed: Story = { args: { row: rows.failed("components-dialog--open") } };
export const FailedWithNoImage: Story = { args: { row: { ...rows.failed("components-dialog--open"), goldenHash: null } } };
export const Approved: Story = { args: { row: rows.changed("components-button--primary", approved()) } };
// Someone said what's wrong, and it waits on the agent: no Approve in bulk, and out of what needs a decision.
export const Rejected: Story = {
  args: { row: BUTTON, notes: [note(3, { story: BUTTON.story, imageHash: BUTTON.imageHash, text: "The label's clipped on the right." })] },
  play: async ({ canvasElement }) => {
    // The page's own label, in the innermost main, since the list's is hidden at this width.
    const page = within(within(canvasElement).getAllByRole("main").at(-1)!);
    await expect(page.getAllByText("Rejected")[0]).toBeVisible();
  },
};
export const ApprovalUndone: Story = { args: { row: rows.changed("components-button--primary", undone("reviewer@example.com")) } };
// Deciding on the last undecided image: on someone's own machine, back to the list, and in the cloud, on to the pull request.
const LAST_DECIDED = { row: rows.changed("components-button--primary", approved()), search: "?show=undecided" };
export const EveryImageDecided: Story = {
  args: LAST_DECIDED,
  play: async ({ canvasElement }) => {
    expect(within(canvasElement).getByRole("link", { name: "Back to the list" })).toBeVisible();
  },
};
export const EveryImageDecidedInTheCloud: Story = {
  args: { ...LAST_DECIDED, pullRequest: PULL_REQUEST },
  play: async ({ canvasElement }) => {
    expect(within(canvasElement).getByRole("link", { name: `#102 ${PULL_REQUEST.title}` })).toHaveAttribute("href", PULL_REQUEST.url);
  },
};
// An approval moves on to the next story at once, and another can be made while it's on its way.
let approval: (recorded: boolean) => void = () => undefined;
export const ApprovingMovesOnAtOnce: Story = {
  args: { row: BUTTON, others: NEIGHBORS, state: { decide: fn(() => new Promise<boolean>((resolve) => (approval = resolve))) } },
  play: async ({ args }) => {
    const asked = window.location.href;
    await userEvent.keyboard("a");
    expect(window.location.pathname).toBe(storyPath(BATCH_ID, "pages-settings--account"));
    window.history.replaceState(null, "", asked);
    await userEvent.keyboard("a");
    expect(args.state!.decide).toHaveBeenCalledTimes(2);
    expect(window.location.pathname).toBe(storyPath(BATCH_ID, "pages-settings--account"));
    window.history.replaceState(null, "", asked);
    approval(true);
  },
};
// One that didn't go through is said on whatever page someone's on by then, with the way back to it.
export const AnApprovalThatDidntGoThrough: Story = {
  args: {
    row: BUTTON,
    others: NEIGHBORS,
    unrecorded: [{ batchId: BATCH_ID, decision: "approved", stories: ["components-badge--new"], error: failure("stale-decision", "These images changed since this page read them, so nothing was decided.") }],
  },
  play: async ({ canvasElement }) => {
    const back = within(canvasElement.ownerDocument.body).getByRole("link", { name: "Back to components-badge--new" });
    await expect(back).toHaveAttribute("href", storyPath(BATCH_ID, "components-badge--new"));
  },
};
export const PlayError: Story = {
  args: { row: rows.playFailed("components-tooltip--hover") },
};
export const RenderedAtTwoTimes: Story = {
  args: {
    row: rows.double("components-button--primary"),
    view: viewOf([rows.double("components-button--primary")], { batch: { scale: 2 } }),
  },
  play: press("f"),
};
export const ReusedPixels: Story = {
  args: { row: BUTTON, view: viewOf([BUTTON], { batch: { reusedFromBatch: OTHER_BATCH_ID } }) },
};

const unrenderedStory = (canRender: boolean) => {
  const shown = canRender ? MIXED : { ...MIXED, canRender: false };
  const story = "pages-home--default";
  return (
    <StoriesLayout view={shown} stale={null} rejected={NOTHING_REJECTED} story={story} search="" navigation={navigationIn(shown, story, "", NOTHING_REJECTED)}>
      <UnrenderedStory view={shown} story={story} navigation={navigationIn(shown, story, "", NOTHING_REJECTED)} renders={rendering({ can: canRender })} onWriteNote={() => undefined} />
    </StoriesLayout>
  );
};
export const NotRendered: Story = { args: { row: BUTTON }, render: () => unrenderedStory(true) };
export const NotRenderedAndCantBe: Story = { args: { row: BUTTON }, render: () => unrenderedStory(false) };

// The same rejection reached from every story, as that route puts the page together, where the list and the page each say so.
const UNDECIDED = "components-button--secondary";
const LISTED = view([rendered(BUTTON.story, { state: "changed", imageHash: BUTTON.imageHash }), rendered(UNDECIDED, { state: "changed", imageHash: BUTTON.imageHash })]);
// The list's render is this batch, so the batch started when the list says it was rendered, and the note came after.
const LISTED_AT = LISTED.stories[0]!.render!.renderedAt;
const REJECTED_NOTES = [note(3, { story: BUTTON.story, imageHash: BUTTON.imageHash, text: "The label's clipped on the right.", at: LISTED_AT + 60_000 })];
export const RejectedAmongEveryStory: Story = {
  args: { row: BUTTON },
  render: () => {
    const batch = viewOf([BUTTON], { batch: { startedAt: LISTED_AT, finishedAt: LISTED_AT + 90_000 } });
    return (
      <StoriesLayout view={LISTED} stale={null} rejected={rejectedIn(LISTED.stories, REJECTED_NOTES)} story={BUTTON.story} search="" navigation={navigationIn(LISTED, BUTTON.story, "", rejectedIn(LISTED.stories, REJECTED_NOTES))}>
        <RenderedStory
          state={stateOf(batch)}
          view={batch}
          story={BUTTON.story}
          feedback={feedbackOf(REJECTED_NOTES)}
          navigation={navigationIn(LISTED, BUTTON.story, "", rejectedIn(LISTED.stories, REJECTED_NOTES))}
          liveStories={[false, () => undefined]}
          renders={rendering()}
          entry={LISTED.stories[0]!}
          rejecting={[null, () => undefined]}
          listStale={false}
          onDecided={async () => undefined}
          onRendered={() => undefined}
        />
      </StoriesLayout>
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvas.getAllByRole("main").at(-1)!);
    await expect(page.getAllByText("Rejected")[0]).toBeVisible();
    // The list's own, which shows once it's dragged wide.
    const listed = (story: string) => within(within(canvas.getByRole("navigation", { name: "Stories" })).getByTitle(story));
    await expect(listed(BUTTON.story).getByText("Rejected")).toBeInTheDocument();
    await expect(listed(UNDECIDED).getByText("Undecided")).toBeInTheDocument();
  },
};
