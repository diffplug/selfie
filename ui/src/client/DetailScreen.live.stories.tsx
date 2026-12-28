import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import type { BatchView, RenderRow } from "../shared/api.ts";
import { rows, viewOf } from "./stories/fixtures.ts";
import { BUTTON, StoryPage, press, writeIn } from "./stories/storyPage.tsx";

const meta = { title: "Pages/Story/Live", component: StoryPage } satisfies Meta<typeof StoryPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WithStorybook: Story = {
  args: { row: BUTTON, view: { ...viewOf([BUTTON]), storybook: { url: "http://127.0.0.1:51234/built-storybooks/abc/", exactStorybook: true } } },
};
export const WithStorybookOfAnotherBuild: Story = {
  args: { row: BUTTON, view: { ...viewOf([BUTTON]), storybook: { url: "http://127.0.0.1:51234/", exactStorybook: false } } },
};
const FRESH = rows.fresh("components-badge--new");
const kept = (row: RenderRow, goldenStorybookUrl: string | null = "./live-story/golden/"): RenderRow => ({ ...row, goldenStorybookUrl });
const liveView = (row: RenderRow, overrides: Partial<BatchView> = {}): BatchView => ({
  ...viewOf([row]),
  storybook: { url: "./live-story/current/", exactStorybook: true },
  ...overrides,
});
const liveLoaded = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await press("l")();
  await waitFor(() => {
    const frames = within(canvasElement).getAllByTitle<HTMLIFrameElement>(/running/);
    for (const frame of frames) expect(frame.contentDocument?.body?.childElementCount).toBeGreaterThan(0);
  });
};
export const Open: Story = { args: { row: kept(BUTTON), view: liveView(kept(BUTTON)) }, play: liveLoaded };
export const NewStory: Story = { args: { row: FRESH, view: liveView(FRESH) }, play: liveLoaded };
export const GoldenNotKept: Story = { args: { row: BUTTON, view: liveView(BUTTON) }, play: liveLoaded };
/** Its story focuses itself as it loads, and the page's keys must still reach the page. */
export const KeepsTheKeyboard: Story = {
  args: { row: BUTTON, view: liveView(BUTTON, { storybook: { url: "./live-story/grabbing/", exactStorybook: true } }) },
  play: async (context) => {
    await liveLoaded(context);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await waitFor(() => expect(document.activeElement?.tagName).not.toBe("IFRAME"));
    await press("l")();
    await waitFor(() => expect(within(context.canvasElement).queryByTitle(/running/)).toBeNull());
  },
};
/** A phone-sized story, whose golden was still at the environment's size, lays out on each side as its image did. */
export const SizeOfItsOwn: Story = {
  args: { row: kept(BUTTON), view: liveView(kept(BUTTON), { storyViewports: { [BUTTON.story]: { width: 414, height: 896 } } }) },
  play: async (context) => {
    await liveLoaded(context);
    const [golden, current] = within(context.canvasElement).getAllByTitle<HTMLIFrameElement>(/running/);
    await expect(golden!.style.width).toBe("1200px");
    await expect(current!.style.width).toBe("414px");
    await expect(current!.style.height).toBe("896px");
  },
};

/**
 * A browser that won't capture, as a story's is, since nobody's there to allow it. Once refused, a page never asks
 * again, so every story after this one is the same.
 */
const noCapture = () => {
  const devices = navigator.mediaDevices as MediaDevices | undefined;
  if (devices === undefined) return;
  Object.defineProperty(devices, "getDisplayMedia", { configurable: true, value: () => Promise.reject(new DOMException("Nobody's there to allow it.", "NotAllowedError")) });
  return () => void delete (devices as { getDisplayMedia?: unknown }).getDisplayMedia;
};
/** Pointed at, `r` rejects the live story as it is: the note is on the image beside it, with what its page said of the box. */
export const RejectsAsItIs: Story = {
  args: { row: kept(BUTTON), view: liveView(kept(BUTTON)), add: fn(async () => undefined) },
  beforeEach: noCapture,
  play: async (context) => {
    const { args, canvasElement } = context;
    await liveLoaded(context);
    const [, current] = canvasElement.querySelectorAll<HTMLElement>(".selfie-live-frame");
    await userEvent.hover(current!);
    await press("r")();
    const window = await within(canvasElement).findByRole("dialog", { name: `Rejecting ${BUTTON.story}, as it ran` });
    const overlay = current!.querySelector<HTMLElement>(".selfie-live-overlay")!;
    const { left, top, width, height } = overlay.getBoundingClientRect();
    // Around the button, at the top left of the story.
    await userEvent.pointer([
      { keys: "[MouseLeft>]", target: overlay, coords: { clientX: left + 2, clientY: top + 2 } },
      { target: overlay, coords: { clientX: left + width * 0.6, clientY: top + height * 0.4 } },
      { keys: "[/MouseLeft]", target: overlay, coords: { clientX: left + width * 0.6, clientY: top + height * 0.4 } },
    ]);
    await expect(overlay.querySelector(".selfie-note-box[data-drawing]")).not.toBeNull();
    writeIn(window, "The label is too close to the edge");
    await userEvent.click(within(window).getByRole("button", { name: /^Save note/ }));
    await waitFor(() =>
      expect(args.add).toHaveBeenCalledWith(
        expect.objectContaining({
          imageHash: BUTTON.imageHash,
          box: null,
          live: expect.objectContaining({
            side: "current",
            capture: null,
            report: expect.objectContaining({ inBox: { elements: [expect.objectContaining({ role: "button", text: "The current button" })], more: 0 } }),
          }),
        }),
      ),
    );
  },
};
/** Its own button under each live story does the same, for one that has the keyboard, where `r` is the story's. */
export const RejectsFromUnderIt: Story = {
  args: { row: kept(BUTTON), view: liveView(kept(BUTTON)) },
  beforeEach: noCapture,
  play: async (context) => {
    await liveLoaded(context);
    const [golden] = within(context.canvasElement).getAllByRole("button", { name: "Reject as it is now" });
    await userEvent.click(golden!);
    // Beside a changed story's golden, so it notes the golden rather than rejecting the story.
    await within(context.canvasElement).findByRole("dialog", { name: `Noting the golden of ${BUTTON.story}` });
    await expect(within(context.canvasElement).getByText(/can't capture it/)).toBeVisible();
  },
};
/** A note beside a changed story's golden is for the agent and rejects nothing, but shows in the window it was written in. */
export const NotesTheGolden: Story = {
  args: { row: kept(BUTTON), view: liveView(kept(BUTTON)) },
  beforeEach: noCapture,
  play: async (context) => {
    const { canvasElement } = context;
    await liveLoaded(context);
    const [golden] = canvasElement.querySelectorAll<HTMLElement>(".selfie-live-frame");
    await userEvent.hover(golden!);
    await press("r")();
    const window = await within(canvasElement).findByRole("dialog", { name: `Noting the golden of ${BUTTON.story}` });
    await expect(within(window).getByText(/doesn't reject the story/)).toBeVisible();
    writeIn(window, "The golden's label was already clipped");
    await userEvent.click(within(window).getByRole("button", { name: /^Save note/ }));
    await expect(await within(window).findByText("The golden's label was already clipped")).toBeVisible();
    await expect(within(window).getByRole("button", { name: /^Done/ })).toBeEnabled();
  },
};
