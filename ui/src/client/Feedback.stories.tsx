import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within, waitFor } from "storybook/test";
import type { Note } from "../shared/api.ts";
import { NewerBatchBanner, Shelf } from "./Feedback.tsx";
import { storyPath } from "./router.tsx";
import { failure, feedbackOf, note, OTHER_BATCH_ID, BATCH_ID } from "./stories/fixtures.ts";

interface Args {
  readonly notes?: readonly Note[];
  /** The story on screen. */
  readonly current?: string;
  readonly failed?: boolean;
}

function Bar({ notes = [], current, failed = false }: Args) {
  const feedback = feedbackOf(notes, failed ? { error: failure("unreachable", "Can't reach the Selfie server. Is selfie ui still running?") } : {});
  return <Shelf feedback={feedback} pending={notes} current={current ?? null} storyHref={(story) => storyPath(BATCH_ID, story, "")} />;
}

const meta = { title: "Parts/Shelf", component: Bar } satisfies Meta<typeof Bar>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens or closes the list, which this browser remembers, so each story says which it wants. */
const listOpen = (open: boolean) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const title = within(canvasElement).getByRole("button", { name: /^Notes to send to agent/ });
  if ((title.getAttribute("aria-expanded") === "true") !== open) await userEvent.click(title);
};

const SOME = [
  note(11, { box: { x: 32, y: 450, width: 160, height: 36 }, text: "Too quiet. Should this be the page's main action?" }),
  note(13, { text: "The whole page feels cramped." }),
  note(12, { story: "pages-home--default", text: "A note long enough that it has to stop somewhere in the list, since a long one shouldn't push everything else off the page, however much someone had to say about this, and they had a lot to say about it, line after line." }),
];

export const NoNotesShowsNothing: Story = { args: {} };
export const Closed: Story = { args: { notes: SOME }, play: listOpen(false) };
export const Open: Story = { args: { notes: SOME }, play: listOpen(true) };
export const OnAStoryWithNotes: Story = { args: { notes: SOME, current: "components-button--primary" }, play: listOpen(true) };
export const CouldNotReachTheServer: Story = { args: { notes: SOME, failed: true }, play: listOpen(true) };
/** A note that wasn't kept says so on a closed shelf, which is how the shelf starts. */
export const CouldNotReachTheServerWhileClosed: Story = {
  args: { notes: SOME, failed: true },
  play: async (context) => {
    await listOpen(false)(context);
    await expect(within(context.canvasElement).getByText(/^Can't reach the Selfie server/)).toBeVisible();
  },
};
export const ANewerBatchFromThisFolder: Story = { render: () => <NewerBatchBanner latestBatchId={OTHER_BATCH_ID} batchId={BATCH_ID} story={null} /> };
export const ANewerBatchWhileOnAStory: Story = { render: () => <NewerBatchBanner latestBatchId={OTHER_BATCH_ID} batchId={BATCH_ID} story="components-button--primary" /> };
/** The browser's clipboard, as each story wants it to answer. */
const clipboardThat = (answer: (text: string) => Promise<void>) => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: answer } });
};

export const Copied: Story = {
  args: { notes: SOME },
  play: async (context) => {
    clipboardThat(async () => undefined);
    await listOpen(true)(context);
    await userEvent.click(within(context.canvasElement).getByRole("button", { name: "Copy all" }));
    await expect(await within(context.canvasElement).findByRole("button", { name: "Copied" })).toBeVisible();
    await expect(within(context.canvasElement).getByRole("status")).toHaveTextContent("Paste it to your agent");
  },
};

/** Only when the browser won't copy does the text show, for someone to copy themselves. */
export const CopyRefused: Story = {
  args: { notes: SOME },
  play: async (context) => {
    clipboardThat(() => Promise.reject(new DOMException("Not allowed", "NotAllowedError")));
    await listOpen(true)(context);
    await userEvent.click(within(context.canvasElement).getByRole("button", { name: "Copy all" }));
    // A dialog's content is there before it's visible, as it opens, so this has to keep asking.
    await waitFor(() => expect(within(document.body).getByRole("textbox", { name: "Text for your agent" })).toBeVisible());
  },
};
