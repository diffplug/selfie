import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fireEvent, fn, userEvent, waitFor, within } from "storybook/test";
import type { RenderRow } from "../shared/api.ts";
import { DetailScreen } from "./DetailScreen.tsx";
import { flashNote } from "./hoveredNote.tsx";
import { BatchFrame } from "./stories/BatchFrame.tsx";
import { feedbackOf, note, rows, stateOf, viewOf } from "./stories/fixtures.ts";
import { HASHES } from "./stories/images.generated.ts";
import { BUTTON, NEIGHBORS, SEVERAL, StoryPage, moveRendered, press, stackedImagesLoaded, writeIn } from "./stories/storyPage.tsx";

const meta = { title: "Pages/Story/Notes", component: StoryPage } satisfies Meta<typeof StoryPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const rejectionWindow = (canvasElement: HTMLElement) => within(canvasElement).findByRole("dialog", { name: /^Rejecting/ });

/** The agent's change to an added story, which has no golden: what's compared is the image the note is on. */
const SINCE_NOTED = { ...BUTTON, state: "added" as const, goldenHash: null };
export const NewStoryComparedWithItsNote: Story = {
  args: { row: SINCE_NOTED, notes: [note(1, { story: BUTTON.story, imageHash: BUTTON.goldenHash })] },
};
export const NewStoryComparedWithItsNoteStacked: Story = {
  args: { row: SINCE_NOTED, notes: [note(1, { story: BUTTON.story, imageHash: BUTTON.goldenHash })] },
  play: press("f", "f"),
};
/** The second round on an added story: once a note is on its current image, there's no older one to compare it with, and so no hunks. */
export const NoteSavedOnTheSelectedHunksOfANewStory: Story = {
  args: { row: SINCE_NOTED, notes: [note(1, { story: BUTTON.story, imageHash: BUTTON.goldenHash })] },
  play: async ({ canvasElement }) => {
    await press("x", "r")();
    const rejecting = await rejectionWindow(canvasElement);
    writeIn(rejecting, "Still too quiet.");
    await userEvent.click(within(rejecting).getByRole("button", { name: /^Save note/ }));
    await expect(await within(rejecting).findByRole("list", { name: "Notes on this story" })).toBeVisible();
    await expect(within(canvasElement).queryByRole("region", { name: "Hunks" })).toBeNull();
  },
};
export const NewStoryWithANoteOnItself: Story = {
  args: { row: SINCE_NOTED, notes: [note(1, { story: BUTTON.story, imageHash: BUTTON.imageHash })] },
};
const onTheButton = { story: BUTTON.story, imageHash: BUTTON.imageHash, box: { x: 32, y: 450, width: 160, height: 36 } };
export const NotesOnThisStory: Story = {
  args: {
    row: BUTTON,
    notes: [
      note(11, { ...onTheButton, text: "Too quiet. Should this be the page's main action?" }),
      note(12, { story: BUTTON.story, imageHash: BUTTON.imageHash, text: "Also the whole page feels cramped, so\nlet's give it more room." }),
    ],
  },
};
export const NotesOnThisStoryStacked: Story = { args: { row: BUTTON, notes: [note(11, onTheButton)] }, play: press("f") };
/** Choosing a note on the shelf while stacked on the other image shows the image it's on, where its box is drawn. */
export const ChoosingANoteStackedShowsItsImage: Story = {
  args: { row: BUTTON, notes: [note(11, onTheButton), note(12, { ...onTheButton, imageHash: BUTTON.goldenHash })] },
  play: async ({ canvasElement }) => {
    await press("f", "f")();
    await stackedImagesLoaded(canvasElement);
    await expect(within(canvasElement).getByText(/Showing/).textContent).toContain("Showing golden");
    flashNote(11);
    await waitFor(() => expect(within(canvasElement).getByText(/Showing/).textContent).toContain("Showing current"));
    await expect(canvasElement.querySelector(".selfie-stack .selfie-note-box[data-hovered]")?.textContent).toBe("Note 11");
    flashNote(12);
    await waitFor(() => expect(within(canvasElement).getByText(/Showing/).textContent).toContain("Showing golden"));
    await expect(canvasElement.querySelector(".selfie-stack .selfie-note-box[data-hovered]")?.textContent).toBe("Note 12");
  },
};
export const Rejecting: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await press("r")();
    writeIn(await rejectionWindow(canvasElement), "This label is too quiet");
  },
};
export const RejectingAStoryAlreadyRejected: Story = {
  args: { row: BUTTON, others: NEIGHBORS, notes: [note(11, onTheButton)] },
  play: async ({ canvasElement }) => {
    await press("r")();
    await expect(within(await rejectionWindow(canvasElement)).getByRole("button", { name: /^Go to next change/ })).toBeEnabled();
  },
};
/** A story that's gone, rejected with a note on its golden, which is what it shows. */
export const RejectingARemovedStory: Story = {
  args: { row: rows.removed("components-legacy--old"), others: NEIGHBORS },
  play: async ({ canvasElement }) => {
    await press("r")();
    const rejecting = await rejectionWindow(canvasElement);
    writeIn(rejecting, "Keep this story");
    await userEvent.click(within(rejecting).getByRole("button", { name: /^Save note/ }));
    await expect(await within(rejecting).findByRole("button", { name: /^Go to next change/ })).toBeEnabled();
    // The page's own label, in the innermost main.
    await expect(within(within(canvasElement).getAllByRole("main").at(-1)!).getAllByText("Rejected")[0]).toBeVisible();
  },
};
export const RejectingSelectedHunks: Story = {
  args: { row: SEVERAL },
  play: async ({ canvasElement }) => {
    await press("x", "r")();
    await rejectionWindow(canvasElement);
  },
};
/** A note on the golden also holds the story's own image, which is the one a later render is told apart from. */
export const ANoteOnTheGoldenHoldsTheStorysOwnImage: Story = {
  args: { row: BUTTON, add: fn(async () => undefined) },
  play: async ({ args, canvasElement }) => {
    await press("f", "f", "r")();
    const window = await rejectionWindow(canvasElement);
    writeIn(window, "The old label was clipped too");
    await userEvent.click(within(window).getByRole("button", { name: /^Save note/ }));
    await expect(args.add).toHaveBeenCalledWith(expect.objectContaining({ imageHash: BUTTON.goldenHash, renderedHash: BUTTON.imageHash }));
  },
};
/** Side by side shows every image, so a note there is on the story's own one, and not on what was last stacked, or on a box drawn there. */
export const ANoteSideBySideIsOnTheStorysOwnImage: Story = {
  args: { row: BUTTON, add: fn(async () => undefined) },
  play: async ({ args, canvasElement }) => {
    await press("f", "f")();
    await stackedImagesLoaded(canvasElement);
    const stack = canvasElement.querySelector<HTMLElement>(".selfie-stack")!;
    const { left, top } = stack.getBoundingClientRect();
    await userEvent.pointer([
      { keys: "[MouseLeft>]", target: stack, coords: { clientX: left + 100, clientY: top + 60 } },
      { target: stack, coords: { clientX: left + 400, clientY: top + 160 } },
      { keys: "[/MouseLeft]", target: stack, coords: { clientX: left + 400, clientY: top + 160 } },
    ]);
    const window = await rejectionWindow(canvasElement);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Side by side" }));
    writeIn(window, "The label is clipped");
    await userEvent.click(within(window).getByRole("button", { name: /^Save note/ }));
    await expect(args.add).toHaveBeenCalledWith(expect.objectContaining({ imageHash: BUTTON.imageHash, box: null }));
  },
};
export const DrawingABox: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await press("f")();
    await stackedImagesLoaded(canvasElement);
    const stack = canvasElement.querySelector<HTMLElement>(".selfie-stack")!;
    const { left, top } = stack.getBoundingClientRect();
    await userEvent.pointer([
      { keys: "[MouseLeft>]", target: stack, coords: { clientX: left + 100, clientY: top + 60 } },
      { target: stack, coords: { clientX: left + 400, clientY: top + 160 } },
      { keys: "[/MouseLeft]", target: stack, coords: { clientX: left + 400, clientY: top + 160 } },
    ]);
    await rejectionWindow(canvasElement);
    await expect(canvasElement.querySelector(".selfie-note-box[data-drawing]")).not.toBeNull();
  },
};
/** A second finger put down while a box is drawn neither starts it again nor finishes it. */
export const DrawingABoxWithOnePointer: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await press("f")();
    await stackedImagesLoaded(canvasElement);
    const stack = canvasElement.querySelector<HTMLElement>(".selfie-stack")!;
    const { left, top } = stack.getBoundingClientRect();
    // 1 is the mouse, which the browser lets an element capture. 7 is a made-up finger it would refuse, so it only
    // comes second, where nothing captures it.
    const [first, second] = [{ pointerId: 1, button: 0 }, { pointerId: 7, button: 0 }];
    await fireEvent.pointerDown(stack, { ...first, clientX: left + 100, clientY: top + 60 });
    await fireEvent.pointerMove(stack, { ...first, clientX: left + 300, clientY: top + 120 });
    await moveRendered();
    await fireEvent.pointerDown(stack, { ...second, clientX: left + 500, clientY: top + 300 });
    await fireEvent.pointerUp(stack, second);
    await expect(within(canvasElement).queryByRole("dialog", { name: /^Rejecting/ })).toBeNull();
    await fireEvent.pointerMove(stack, { ...first, clientX: left + 400, clientY: top + 160 });
    await fireEvent.pointerUp(stack, { ...first, clientX: left + 400, clientY: top + 160 });
    await rejectionWindow(canvasElement);
    const drawn = canvasElement.querySelector<HTMLElement>(".selfie-note-box[data-drawing]")!.getBoundingClientRect();
    await expect(Math.round(drawn.width)).toBeGreaterThan(290);
  },
};
const UNCHANGED = { ...BUTTON, story: "components-button--secondary", state: "unchanged" as const, goldenHash: BUTTON.imageHash };
/** Moves on to an unchanged story, whose row is read only once it's asked for, so the page is finding it for a moment, and back. */
function OnToAnUnchangedStory() {
  const view = viewOf([BUTTON]);
  const [story, setStory] = useState(BUTTON.story);
  const [unchanged, setUnchanged] = useState<readonly RenderRow[] | null>(null);
  const state = stateOf(view, { unchanged, loadUnchanged: () => setUnchanged([UNCHANGED]) });
  return (
    <>
      <button type="button" onClick={() => setStory(story === BUTTON.story ? UNCHANGED.story : BUTTON.story)}>
        Go to the other story
      </button>
      <BatchFrame view={view} state={state} story={story}>
        {(navigation) => navigation !== null && <DetailScreen state={state} view={view} story={story} search="" feedback={feedbackOf()} navigation={navigation} />}
      </BatchFrame>
    </>
  );
}
/** Left with its rejection window open, which neither the next story nor coming back opens again. */
export const RejectingOneStoryAsksNothingOfTheNext: Story = {
  args: { row: BUTTON },
  render: () => <OnToAnUnchangedStory />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: /^Reject/ }));
    await rejectionWindow(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Go to the other story" }));
    await canvas.findByRole("heading", { name: UNCHANGED.story });
    await moveRendered();
    await expect(canvas.queryByRole("dialog", { name: /^Rejecting/ })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Go to the other story" }));
    await canvas.findByRole("heading", { name: BUTTON.story });
    await moveRendered();
    await expect(canvas.queryByRole("dialog", { name: /^Rejecting/ })).toBeNull();
  },
};
/** A story someone asked to reject before it had an image, as every story's page shows it once it's rendered, and again under a new batch. */
function RejectedBeforeItRendered() {
  const view = viewOf([BUTTON]);
  const [batch, setBatch] = useState(0);
  const rejecting = useState<string | null>(BUTTON.story);
  return (
    <>
      <button type="button" onClick={() => setBatch(batch + 1)}>
        Render again
      </button>
      <BatchFrame view={view} state={stateOf(view)} story={BUTTON.story}>
        {(navigation) => navigation !== null && <DetailScreen key={batch} state={stateOf(view)} view={view} story={BUTTON.story} search="" feedback={feedbackOf()} navigation={navigation} rejecting={rejecting} />}
      </BatchFrame>
    </>
  );
}
export const RejectingFromBeforeItRenderedOpensOnce: Story = {
  args: { row: BUTTON },
  render: () => <RejectedBeforeItRendered />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(within(await rejectionWindow(canvasElement)).getByRole("textbox")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(canvas.getByRole("button", { name: "Render again" }));
    await moveRendered();
    await expect(canvas.queryByRole("dialog", { name: /^Rejecting/ })).toBeNull();
  },
};
/** A new story that failed on its first render, so there's no image to put a note on, only the story, which `r` still rejects. */
export const RejectingAStoryWithNoImage: Story = {
  args: { row: { ...rows.failed("components-dialog--open"), goldenHash: null }, add: fn(async () => undefined) },
  play: async ({ args, canvasElement }) => {
    await press("?")();
    const body = within(canvasElement.ownerDocument.body);
    await expect(within(await body.findByRole("dialog", { name: "Keyboard shortcuts" })).queryByText(/^Reject/)).not.toBeNull();
    await press("{Escape}")();
    await waitFor(() => expect(body.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull());
    await press("r")();
    const window = await rejectionWindow(canvasElement);
    writeIn(window, "It throws on open");
    await userEvent.click(within(window).getByRole("button", { name: /^Save note/ }));
    await expect(args.add).toHaveBeenCalledWith(expect.objectContaining({ imageHash: null, renderedHash: null, box: null }));
  },
};
/** A button an agent has since changed, and a note on the image from before that. */
const FIXED = rows.changed("components-button--primary");
const ON_THE_OLD_IMAGE = note(21, { story: FIXED.story, imageHash: HASHES.fresh, box: { x: 32, y: 360, width: 160, height: 36 }, text: "Make this green." });
export const AgentChangedIt: Story = { args: { row: FIXED, notes: [ON_THE_OLD_IMAGE] } };
export const WhenNotedLayer: Story = {
  args: { row: FIXED, notes: [ON_THE_OLD_IMAGE] },
  play: async ({ canvasElement }) => {
    await press("w")();
    await stackedImagesLoaded(canvasElement);
    await expect(within(canvasElement).getByText(/Showing/).textContent).toContain("when noted");
    await expect(canvasElement.querySelector(".selfie-note-box")).not.toBeNull();
  },
};
export const SelectedHunksMeanNothingOnTheImageWhenNoted: Story = {
  args: { row: FIXED, notes: [ON_THE_OLD_IMAGE] },
  play: async ({ canvasElement }) => {
    await press("x", "w")();
    await stackedImagesLoaded(canvasElement);
    await expect(canvasElement.querySelector(".selfie-stack .selfie-hunk")).toBeNull();
  },
};
/** Rejected on an older image, and since rendered as what's approved: the golden is the current image, so the noted one is all there is to flip to. */
const APPROVED_SINCE = { ...FIXED, state: "unchanged" as const, goldenHash: FIXED.imageHash };
const showing = (canvasElement: HTMLElement) => within(canvasElement).getByText(/Showing/).textContent;
export const UnchangedFlipsToTheImageWhenNoted: Story = {
  args: { row: APPROVED_SINCE, notes: [ON_THE_OLD_IMAGE] },
  play: async ({ canvasElement }) => {
    await press("f")();
    await stackedImagesLoaded(canvasElement);
    await expect(showing(canvasElement)).toContain(" flips current and when noted.");
    await press("f")();
    await expect(showing(canvasElement)).toContain("Showing when noted");
    await press("f")();
    await expect(showing(canvasElement)).toContain("Showing current");
  },
};
export const UnchangedWithANoteShortcuts: Story = {
  args: { row: APPROVED_SINCE, notes: [ON_THE_OLD_IMAGE] },
  play: async ({ canvasElement }) => {
    await press("?")();
    // A dialog is outside the canvas.
    const shortcuts = within(await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "Keyboard shortcuts" }));
    for (const words of [/flip between/, "Show the image a note was written on"]) await expect(shortcuts.queryByText(words)).not.toBeNull();
    for (const words of ["Show the diff", /^Center on/, "Next hunk", "Previous hunk", /^Select the hunk/]) await expect(shortcuts.queryByText(words)).toBeNull();
  },
};
/** A story that's gone, with a note on an image from before its golden: there's no current image, so it's the golden that flips. */
export const RemovedFlipsBetweenTheGoldenAndWhenNoted: Story = {
  args: { row: rows.removed("components-legacy--old"), notes: [note(31, { story: "components-legacy--old", imageHash: HASHES.fresh })] },
  play: async ({ canvasElement }) => {
    await press("f")();
    await stackedImagesLoaded(canvasElement);
    await expect(showing(canvasElement)).toContain(" flips golden and when noted.");
    await expect(showing(canvasElement)).toContain("Showing golden");
    await press("f")();
    await expect(showing(canvasElement)).toContain("Showing when noted");
    await press("f")();
    await expect(showing(canvasElement)).toContain("Showing golden");
  },
};
/** A lift that comes before the last move has rendered still finishes the box the pointer drew. */
export const DrawingABoxLiftedBeforeItsMoveRendered: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await press("f")();
    await stackedImagesLoaded(canvasElement);
    const stack = canvasElement.querySelector<HTMLElement>(".selfie-stack")!;
    const { left, top } = stack.getBoundingClientRect();
    const mouse = { pointerId: 1, button: 0 };
    await fireEvent.pointerDown(stack, { ...mouse, clientX: left + 100, clientY: top + 60 });
    await fireEvent.pointerMove(stack, { ...mouse, clientX: left + 400, clientY: top + 160 });
    await fireEvent.pointerUp(stack, { ...mouse, clientX: left + 400, clientY: top + 160 });
    await rejectionWindow(canvasElement);
    const drawn = canvasElement.querySelector<HTMLElement>(".selfie-note-box[data-drawing]")!.getBoundingClientRect();
    await expect(Math.round(drawn.width)).toBeGreaterThan(290);
  },
};
/** Goes to another changed story while the button is still down. */
function OnToAnotherStoryMidDrag() {
  const view = viewOf([BUTTON, SEVERAL]);
  const [story, setStory] = useState(BUTTON.story);
  return (
    <>
      <button type="button" onClick={() => setStory(story === BUTTON.story ? SEVERAL.story : BUTTON.story)}>
        Go to the other story
      </button>
      <BatchFrame view={view} state={stateOf(view)} story={story}>
        {(navigation) => navigation !== null && <DetailScreen state={stateOf(view)} view={view} story={story} search="" feedback={feedbackOf()} navigation={navigation} />}
      </BatchFrame>
    </>
  );
}
/**
 * A drag begun on one story and carried on after leaving it draws nothing on the next, which isn't rejected by its
 * release, and what it drew before leaving is gone on coming back.
 */
export const DragCarriedOntoTheNextStoryDrawsNothing: Story = {
  args: { row: BUTTON },
  render: () => <OnToAnotherStoryMidDrag />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await press("f")();
    await stackedImagesLoaded(canvasElement);
    const stack = canvasElement.querySelector<HTMLElement>(".selfie-stack")!;
    const { left, top } = stack.getBoundingClientRect();
    const mouse = { pointerId: 1, button: 0 };
    await fireEvent.pointerDown(stack, { ...mouse, clientX: left + 100, clientY: top + 60 });
    await fireEvent.pointerMove(stack, { ...mouse, clientX: left + 300, clientY: top + 120 });
    await moveRendered();
    await fireEvent.click(canvas.getByRole("button", { name: "Go to the other story" }));
    await canvas.findByRole("heading", { name: SEVERAL.story });
    await stackedImagesLoaded(canvasElement);
    const next = canvasElement.querySelector<HTMLElement>(".selfie-stack")!;
    await fireEvent.pointerMove(next, { ...mouse, clientX: left + 400, clientY: top + 160 });
    await moveRendered();
    await expect(canvasElement.querySelector(".selfie-note-box[data-drawing]")).toBeNull();
    await fireEvent.pointerUp(next, { ...mouse, clientX: left + 400, clientY: top + 160 });
    await moveRendered();
    await expect(canvas.queryByRole("dialog", { name: /^Rejecting/ })).toBeNull();
    await fireEvent.click(canvas.getByRole("button", { name: "Go to the other story" }));
    await canvas.findByRole("heading", { name: BUTTON.story });
    await stackedImagesLoaded(canvasElement);
    await expect(canvasElement.querySelector(".selfie-note-box[data-drawing]")).toBeNull();
  },
};
/** A click on the image while a note is written about the box drawn there, as to look at it again, keeps the box. */
export const AClickKeepsTheBoxDrawn: Story = {
  args: { row: BUTTON, add: fn(async () => undefined) },
  play: async ({ args, canvasElement }) => {
    await press("f")();
    await stackedImagesLoaded(canvasElement);
    const stack = canvasElement.querySelector<HTMLElement>(".selfie-stack")!;
    const { left, top } = stack.getBoundingClientRect();
    const mouse = { pointerId: 1, button: 0 };
    await fireEvent.pointerDown(stack, { ...mouse, clientX: left + 100, clientY: top + 60 });
    await fireEvent.pointerMove(stack, { ...mouse, clientX: left + 400, clientY: top + 160 });
    await fireEvent.pointerUp(stack, { ...mouse, clientX: left + 400, clientY: top + 160 });
    const window = await rejectionWindow(canvasElement);
    await moveRendered();
    await fireEvent.pointerDown(stack, { ...mouse, clientX: left + 250, clientY: top + 100 });
    await fireEvent.pointerUp(stack, { ...mouse, clientX: left + 250, clientY: top + 100 });
    await moveRendered();
    await expect(canvasElement.querySelector(".selfie-note-box[data-drawing]")).not.toBeNull();
    writeIn(window, "The label is clipped");
    await userEvent.click(within(window).getByRole("button", { name: /^Save note/ }));
    await expect(args.add).toHaveBeenCalledWith(expect.objectContaining({ box: expect.anything() }));
  },
};
