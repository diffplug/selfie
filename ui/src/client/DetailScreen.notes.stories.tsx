import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, fn, userEvent, within } from "storybook/test";
import { note, rows } from "./stories/fixtures.ts";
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
    // A lift decides by the box as last rendered.
    await moveRendered();
    await fireEvent.pointerUp(stack, first);
    await rejectionWindow(canvasElement);
    const drawn = canvasElement.querySelector<HTMLElement>(".selfie-note-box[data-drawing]")!.getBoundingClientRect();
    await expect(Math.round(drawn.width)).toBeGreaterThan(290);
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
