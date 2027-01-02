import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import { DetailScreen } from "./DetailScreen.tsx";
import { BatchFrame } from "./stories/BatchFrame.tsx";
import { feedbackOf, rows, stateOf, viewOf } from "./stories/fixtures.ts";
import { BUTTON, drawOn, flipOf, NEIGHBORS, pointAt, press, pressSettled, settled, SEVERAL, showing, StoryPage } from "./stories/storyPage.tsx";

const meta = { title: "Pages/Story/Comparing", component: StoryPage } satisfies Meta<typeof StoryPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const TALLER = rows.taller("components-list--with-new-row");

export const Changed: Story = { args: { row: BUTTON, others: NEIGHBORS } };
/** From both images, the golden for a moment, and then the current one. */
export const Flipped: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await pressSettled("f")({ canvasElement });
    await expect(showing(canvasElement)).toBe("Current");
  },
};
export const FlippedToTheGolden: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await pressSettled("f", "f")({ canvasElement });
    await expect(showing(canvasElement)).toBe("Golden");
  },
};
export const Closer: Story = { args: { row: BUTTON }, play: pressSettled("f", "z") };
export const TallPage: Story = { args: { row: rows.tall("pages-settings--account") } };
/** Folded into columns, since all of it in one would be too small to read. */
export const TallPageFlipped: Story = { args: { row: rows.tall("pages-settings--account") }, play: pressSettled("f") };
export const TallPageCloserWithItsMap: Story = {
  args: { row: rows.tall("pages-settings--account") },
  play: async ({ canvasElement }) => {
    await pressSettled("f", "z")({ canvasElement });
    await expect(canvasElement.querySelector(".selfie-map")).not.toBeNull();
  },
};
export const RowAdded: Story = { args: { row: TALLER } };
export const RowAddedFlipped: Story = { args: { row: TALLER }, play: pressSettled("f") };
/** The pointer is the line, current to its left, with a gap where the golden hasn't the row. */
export const RowAddedWiped: Story = {
  args: { row: TALLER },
  play: async ({ canvasElement }) => {
    await pressSettled("f")({ canvasElement });
    const flip = flipOf(canvasElement);
    await pointAt(flip, 200, 300);
    await pointAt(flip, 500, 300);
    await settled(canvasElement);
  },
};
/** A tall page with 30 rows above all of it, where only those are marked. */
export const PushedDown: Story = { args: { row: rows.pushed("pages-settings--with-a-banner") } };
export const RowRemoved: Story = { args: { row: rows.shorter("components-list--with-row-gone") } };
export const RowRemovedFlipped: Story = { args: { row: rows.shorter("components-list--with-row-gone") }, play: pressSettled("f") };
export const SpacingOnly: Story = { args: { row: rows.spaced("pages-home--with-more-space") } };
export const MovedOnly: Story = { args: { row: rows.moved("pages-home--indented") } };
export const ChangedMovedAndSpacing: Story = { args: { row: rows.mixed("pages-home--redesigned") } };
export const ChangedMovedAndSpacingFlipped: Story = { args: { row: rows.mixed("pages-home--redesigned") }, play: pressSettled("f") };
export const Several: Story = { args: { row: SEVERAL } };
export const CloserOnTheSecondChange: Story = {
  args: { row: SEVERAL },
  play: async ({ canvasElement }) => {
    await pressSettled("f", "n", "n")({ canvasElement });
    await expect(within(canvasElement).getByText(/^Change 2 of/)).toBeVisible();
  },
};
export const Shortcuts: Story = { args: { row: BUTTON }, play: press("?") };
export const Dark: Story = { args: { row: BUTTON }, parameters: { colorMode: "night" } };
export const DarkFlipped: Story = { args: { row: BUTTON }, parameters: { colorMode: "night" }, play: pressSettled("f") };

/** The golden picked from both images, and then a click for the other. */
export const ClickingFlips: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await settled(canvasElement);
    await userEvent.click(canvasElement.querySelector<HTMLElement>('.selfie-crop[data-side="golden"]')!);
    await settled(canvasElement);
    await expect(showing(canvasElement)).toBe("Golden");
    await userEvent.click(flipOf(canvasElement));
    await settled(canvasElement);
    await expect(showing(canvasElement)).toBe("Current");
  },
};
/** A pointer that slips a little on its way down and up is still a click. */
export const ASlipIsAClick: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await pressSettled("f")({ canvasElement });
    await drawOn(flipOf(canvasElement), [100, 100], [103, 103]);
    await fireEvent.click(flipOf(canvasElement));
    await settled(canvasElement);
    await expect(showing(canvasElement)).toBe("Golden");
  },
};
/** Held, the key looks at the other image only until it's let go. */
export const HoldingLooksAndComesBack: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await pressSettled("f")({ canvasElement });
    await fireEvent.keyDown(document.body, { key: "f" });
    await expect(showing(canvasElement)).toBe("Golden");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await fireEvent.keyUp(document.body, { key: "f" });
    await waitFor(() => expect(showing(canvasElement)).toBe("Current"));
    await settled(canvasElement);
  },
};
/** Back from a flip, the keys go through the parts of what changed again. */
export const PartsAfterAFlip: Story = {
  args: { row: SEVERAL },
  play: async ({ canvasElement }) => {
    await pressSettled("f", "s", "n")({ canvasElement });
    await expect(within(canvasElement).getByText(/^Part 2 of 2/)).toBeVisible();
  },
};
/** From a part, closer is on that part, which is a strip at the bottom. */
export const CloserFromAPart: Story = { args: { row: SEVERAL }, play: pressSettled("n", "z") };
export const BackToBothImages: Story = {
  args: { row: BUTTON },
  play: async ({ canvasElement }) => {
    await pressSettled("f", "z", "{Escape}")({ canvasElement });
    await expect(flipOf(canvasElement)).not.toBeNull();
    await pressSettled("{Escape}")({ canvasElement });
    await expect(flipOf(canvasElement)).toBeNull();
  },
};
/** Moves between two stories by a prop, as following a link does. */
function BetweenStories() {
  const view = viewOf([BUTTON, TALLER]);
  const [story, setStory] = useState(BUTTON.story);
  return (
    <>
      <button type="button" onClick={() => setStory(story === BUTTON.story ? TALLER.story : BUTTON.story)}>
        Go to the other story
      </button>
      <BatchFrame view={view} state={stateOf(view)} story={story}>
        {(navigation) => navigation !== null && <DetailScreen state={stateOf(view)} view={view} story={story} search="" feedback={feedbackOf()} navigation={navigation} />}
      </BatchFrame>
    </>
  );
}
/** Flipping goes on from story to story, each all in view and begun on its golden. */
export const StillFlippingOnTheNextStory: Story = {
  args: { row: BUTTON },
  render: () => <BetweenStories />,
  play: async ({ canvasElement }) => {
    await pressSettled("f", "z")({ canvasElement });
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Go to the other story" }));
    await expect(flipOf(canvasElement).hasAttribute("data-closer")).toBe(false);
    await settled(canvasElement);
    await expect(flipOf(canvasElement).querySelector("canvas")).toHaveAttribute("aria-label", `Current image of ${TALLER.story}`);
  },
};
