import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fireEvent, fn, userEvent, waitFor, within } from "storybook/test";
import type { RenderRow } from "../shared/api.ts";
import { DetailScreen } from "./DetailScreen.tsx";
import { flashNote } from "./hoveredNote.tsx";
import { BatchFrame } from "./stories/BatchFrame.tsx";
import { feedbackOf, note, rows, stateOf, viewOf } from "./stories/fixtures.ts";
import { HASHES } from "./stories/images.generated.ts";
import { BUTTON, NEIGHBORS, SEVERAL, StoryPage, drawOn, flipOf, moveRendered, press, pressSettled, settled, showing, writeIn } from "./stories/storyPage.tsx";

const meta = { title: "Pages/Story/Notes", component: StoryPage } satisfies Meta<typeof StoryPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const rejectionWindow = (canvasElement: HTMLElement) => within(canvasElement).findByRole("dialog", { name: /^Rejecting/ });

/** The agent's change to an added story, which has no golden: what's compared is the image the note is on. */
const SINCE_NOTED = { ...BUTTON, state: "added" as const, goldenHash: null };
export const NewStoryComparedWithItsNote: Story = {
  args: { row: SINCE_NOTED, notes: [note(1, { story: BUTTON.story, imageHash: BUTTON.goldenHash })] },
};
export const NewStoryComparedWithItsNoteFlipped: Story = {
  args: { row: SINCE_NOTED, notes: [note(1, { story: BUTTON.story, imageHash: BUTTON.goldenHash })] },
  play: pressSettled("f"),
};
/** The second round on an added story: once a note is on its current image, there's no older one to compare it with. */
export const NoteSavedOnAChangeOfANewStory: Story = {
  args: { row: SINCE_NOTED, notes: [note(1, { story: BUTTON.story, imageHash: BUTTON.goldenHash })] },
  play: async ({ canvasElement }) => {
    await pressSettled("n", "r")({ canvasElement });
    const rejecting = await rejectionWindow(canvasElement);
    writeIn(rejecting, "Still too quiet.");
    await userEvent.click(within(rejecting).getByRole("button", { name: /^Save note/ }));
    await expect(await within(rejecting).findByRole("list", { name: "Notes on this story" })).toBeVisible();
    await settled(canvasElement);
    await expect(canvasElement.querySelector(".selfie-both")).toBeNull();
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
export const NotesOnThisStoryFlipped: Story = { args: { row: BUTTON, notes: [note(11, onTheButton)] }, play: pressSettled("f") };
/** Choosing a note on the shelf while the other image is up shows the image it's on, where its box is drawn. */
export const ChoosingANoteShowsItsImage: Story = {
  args: { row: BUTTON, notes: [note(11, onTheButton), note(12, { ...onTheButton, imageHash: BUTTON.goldenHash })] },
  play: async ({ canvasElement }) => {
    await pressSettled("f", "f")({ canvasElement });
    await expect(showing(canvasElement)).toBe("Golden");
    flashNote(11);
    await waitFor(() => expect(showing(canvasElement)).toBe("Current"));
    await expect(canvasElement.querySelector(".selfie-flip .selfie-note-box[data-hovered]")?.textContent).toBe("Note 11");
    flashNote(12);
    await waitFor(() => expect(showing(canvasElement)).toBe("Golden"));
    await expect(canvasElement.querySelector(".selfie-flip .selfie-note-box[data-hovered]")?.textContent).toBe("Note 12");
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
export const RejectingAChange: Story = {
  args: { row: SEVERAL, add: fn(async () => undefined) },
  play: async ({ args, canvasElement }) => {
    await pressSettled("f", "n", "r")({ canvasElement });
    const window = await rejectionWindow(canvasElement);
    await expect(canvasElement.querySelector(".selfie-note-box[data-drawing]")).not.toBeNull();
    writeIn(window, "Put this back");
    await userEvent.click(within(window).getByRole("button", { name: /^Save note/ }));
    await expect(args.add).toHaveBeenCalledWith(expect.objectContaining({ imageHash: SEVERAL.imageHash, box: expect.objectContaining({ width: expect.any(Number) }) }));
  },
};
/** A note on the golden also holds the story's own image, which is the one a later render is told apart from. */
export const ANoteOnTheGoldenHoldsTheStorysOwnImage: Story = {
  args: { row: BUTTON, add: fn(async () => undefined) },
  play: async ({ args, canvasElement }) => {
    await pressSettled("f", "f")({ canvasElement });
    await drawOn(flipOf(canvasElement), [100, 60], [400, 160]);
    const window = await rejectionWindow(canvasElement);
    writeIn(window, "The old label was clipped too");
    await userEvent.click(within(window).getByRole("button", { name: /^Save note/ }));
    await expect(args.add).toHaveBeenCalledWith(expect.objectContaining({ imageHash: BUTTON.goldenHash, renderedHash: BUTTON.imageHash, box: expect.anything() }));
  },
};
/** With nothing drawn, a note is about the story, so it's on the story's own image, whichever's up. */
export const ANoteOnAllOfItIsOnTheStorysOwnImage: Story = {
  args: { row: BUTTON, add: fn(async () => undefined) },
  play: async ({ args, canvasElement }) => {
    await pressSettled("f", "f", "r")({ canvasElement });
    const window = await rejectionWindow(canvasElement);
    writeIn(window, "The label is clipped");
    await userEvent.click(within(window).getByRole("button", { name: /^Save note/ }));
    await expect(args.add).toHaveBeenCalledWith(expect.objectContaining({ imageHash: BUTTON.imageHash, box: null }));
  },
};
/** Drawn where the golden has a row less above it, a box is still on the pixels it was drawn around. */
export const ABoxBelowAGapIsOnItsImagesOwnPixels: Story = {
  args: { row: rows.taller("components-list--with-new-row"), add: fn(async () => undefined) },
  play: async ({ args, canvasElement }) => {
    await settled(canvasElement);
    const crops = [...canvasElement.querySelectorAll<HTMLElement>(".selfie-crop")];
    const boxes: { readonly y: number }[] = [];
    for (const crop of crops) {
      const { height } = crop.getBoundingClientRect();
      await drawOn(crop, [20, height * 0.8], [120, height * 0.9]);
      const window = await rejectionWindow(canvasElement);
      writeIn(window, "This");
      await userEvent.click(within(window).getByRole("button", { name: /^Save note/ }));
      boxes.push((args.add as ReturnType<typeof fn>).mock.lastCall![0].box);
      await moveRendered();
    }
    // The row the current image has and the golden hasn't is 90 tall.
    await expect(boxes[1]!.y - boxes[0]!.y).toBe(90);
  },
};
/** What was stepped to in a flip is forgotten on leaving it for the live stories, so a note is never on something out of view. */
export const ANoteAfterLeavingAFlipIsOnTheStory: Story = {
  args: { row: SEVERAL, add: fn(async () => undefined) },
  play: async ({ args, canvasElement }) => {
    await pressSettled("f", "n", "n", "l", "r")({ canvasElement });
    const window = await rejectionWindow(canvasElement);
    writeIn(window, "This");
    await userEvent.click(within(window).getByRole("button", { name: /^Save note/ }));
    await expect(args.add).toHaveBeenCalledWith(expect.objectContaining({ imageHash: SEVERAL.imageHash, box: null }));
  },
};
export const DrawingABox: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await pressSettled("f")({ canvasElement });
    await drawOn(flipOf(canvasElement), [100, 60], [400, 160]);
    await rejectionWindow(canvasElement);
    await expect(canvasElement.querySelector(".selfie-note-box[data-drawing]")).not.toBeNull();
    await settled(canvasElement);
  },
};
export const DrawingABoxWithBothImages: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await settled(canvasElement);
    await drawOn(canvasElement.querySelector<HTMLElement>('.selfie-crop[data-side="current"]')!, [30, 60], [300, 160]);
    await rejectionWindow(canvasElement);
    await expect(canvasElement.querySelectorAll(".selfie-note-box[data-drawing]")).toHaveLength(1);
  },
};
/** A second finger put down while a box is drawn neither starts it again nor finishes it. */
export const DrawingABoxWithOnePointer: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await pressSettled("f")({ canvasElement });
    const stack = flipOf(canvasElement);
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
export const WhenNoted: Story = {
  args: { row: FIXED, notes: [ON_THE_OLD_IMAGE] },
  play: async ({ canvasElement }) => {
    await pressSettled("w")({ canvasElement });
    await expect(showing(canvasElement)).toBe("When noted");
    await expect(canvasElement.querySelector(".selfie-note-box")).not.toBeNull();
  },
};
/** Rejected on an older image, and since rendered as what's approved: the golden is the current image, so the noted one is all there is to flip to. */
const APPROVED_SINCE = { ...FIXED, state: "unchanged" as const, goldenHash: FIXED.imageHash };
export const UnchangedFlipsToTheImageWhenNoted: Story = {
  args: { row: APPROVED_SINCE, notes: [ON_THE_OLD_IMAGE] },
  play: async ({ canvasElement }) => {
    await pressSettled("f")({ canvasElement });
    await expect(showing(canvasElement)).toBe("Current");
    await pressSettled("f")({ canvasElement });
    await expect(showing(canvasElement)).toBe("When noted");
  },
};
export const UnchangedWithANoteShortcuts: Story = {
  args: { row: APPROVED_SINCE, notes: [ON_THE_OLD_IMAGE] },
  play: async ({ canvasElement }) => {
    await press("?")();
    // A dialog is outside the canvas.
    const shortcuts = within(await within(canvasElement.ownerDocument.body).findByRole("dialog", { name: "Keyboard shortcuts" }));
    for (const words of [/^Flip between/, "Show the image a note was written on"]) await expect(shortcuts.queryByText(words)).not.toBeNull();
  },
};
/** A story that's gone, with a note on an image from before its golden: there's no current image, so it's the golden that flips. */
export const RemovedFlipsBetweenTheGoldenAndWhenNoted: Story = {
  args: { row: rows.removed("components-legacy--old"), notes: [note(31, { story: "components-legacy--old", imageHash: HASHES.fresh })] },
  play: async ({ canvasElement }) => {
    await pressSettled("f")({ canvasElement });
    await expect(showing(canvasElement)).toBe("Golden");
    await pressSettled("f")({ canvasElement });
    await expect(showing(canvasElement)).toBe("When noted");
  },
};
/** A lift that comes before the last move has rendered still finishes the box the pointer drew. */
export const DrawingABoxLiftedBeforeItsMoveRendered: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await pressSettled("f")({ canvasElement });
    const stack = flipOf(canvasElement);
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
    await pressSettled("f")({ canvasElement });
    const stack = flipOf(canvasElement);
    const { left, top } = stack.getBoundingClientRect();
    const mouse = { pointerId: 1, button: 0 };
    await fireEvent.pointerDown(stack, { ...mouse, clientX: left + 100, clientY: top + 60 });
    await fireEvent.pointerMove(stack, { ...mouse, clientX: left + 300, clientY: top + 120 });
    await moveRendered();
    await fireEvent.click(canvas.getByRole("button", { name: "Go to the other story" }));
    await canvas.findByRole("heading", { name: SEVERAL.story });
    await settled(canvasElement);
    const next = flipOf(canvasElement);
    await fireEvent.pointerMove(next, { ...mouse, clientX: left + 400, clientY: top + 160 });
    await moveRendered();
    await expect(canvasElement.querySelector(".selfie-note-box[data-drawing]")).toBeNull();
    await fireEvent.pointerUp(next, { ...mouse, clientX: left + 400, clientY: top + 160 });
    await moveRendered();
    await expect(canvas.queryByRole("dialog", { name: /^Rejecting/ })).toBeNull();
    await fireEvent.click(canvas.getByRole("button", { name: "Go to the other story" }));
    await canvas.findByRole("heading", { name: BUTTON.story });
    await settled(canvasElement);
    await expect(canvasElement.querySelector(".selfie-note-box[data-drawing]")).toBeNull();
  },
};
/** A click on the image while a note is written about the box drawn there, as to look at it again, keeps the box. */
export const AClickKeepsTheBoxDrawn: Story = {
  args: { row: BUTTON, add: fn(async () => undefined) },
  play: async ({ args, canvasElement }) => {
    await pressSettled("f")({ canvasElement });
    const stack = flipOf(canvasElement);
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
