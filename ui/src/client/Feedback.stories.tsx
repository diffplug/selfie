import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within, waitFor } from "storybook/test";
import type { Note } from "../shared/api.ts";
import { NewerBatchBanner, Shelf } from "./Feedback.tsx";
import { storyPath } from "./router.tsx";
import { failure, feedbackOf, note, OTHER_BATCH_ID, BATCH_ID } from "./stories/fixtures.ts";

interface Args {
  readonly notes?: readonly Note[];
  readonly failed?: boolean;
  readonly agentWaiting?: boolean;
}

function Bar({ notes = [], failed = false, agentWaiting = false }: Args) {
  const feedback = feedbackOf(notes, failed ? { error: failure("unreachable", "Can't reach the Selfie server. Is selfie ui still running?") } : {}, agentWaiting);
  return <Shelf feedback={feedback} storyHref={(story) => storyPath(BATCH_ID, story, "")} />;
}

const meta = { title: "Parts/Shelf", component: Bar } satisfies Meta<typeof Bar>;
export default meta;
type Story = StoryObj<typeof meta>;

const SOME = [
  note(11, { state: "sent", text: "Too quiet. Should this be the page's main action?" }),
  note(12, { story: "pages-home--default", text: "A note long enough that it has to stop somewhere in the list, since a long one shouldn't wrap and push everything else down the page, however much someone had to say about this." }),
];

export const NothingRejectedShowsNothing: Story = { args: {} };
export const Rejections: Story = { args: { notes: SOME } };
export const Folded: Story = {
  args: { notes: SOME },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: /^Rejections/ }));
    await expect(within(canvasElement).queryByRole("button", { name: "Copy all for agent" })).toBeNull();
    // Leaves this browser as it found it, so the other stories open.
    await userEvent.click(within(canvasElement).getByRole("button", { name: /^Rejections/ }));
  },
};
export const CouldNotReachTheServer: Story = { args: { notes: SOME, failed: true } };
export const AgentWaitingWithDrafts: Story = { args: { notes: SOME, agentWaiting: true } };
export const AgentWaitingWithNothingToSend: Story = { args: { notes: [], agentWaiting: true } };
export const AgentWaitingWithAllSent: Story = { args: { notes: [SOME[0]!], agentWaiting: true } };
export const ANewerBatchFromThisFolder: Story = { render: () => <NewerBatchBanner latestBatchId={OTHER_BATCH_ID} batchId={BATCH_ID} story={null} /> };
export const ANewerBatchWhileOnAStory: Story = { render: () => <NewerBatchBanner latestBatchId={OTHER_BATCH_ID} batchId={BATCH_ID} story="components-button--primary" /> };
export const ResolvedRejectionsDontCount: Story = { args: { notes: [note(9, { state: "resolved" }), SOME[0]!] } };
export const CopyDialog: Story = {
  args: { notes: SOME },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Copy all for agent" }));
    // A dialog's content is there before it's visible, as it opens, so this has to keep asking.
    await waitFor(() => expect(within(document.body).getByRole("textbox", { name: "Text for your agent" })).toBeVisible());
  },
};
