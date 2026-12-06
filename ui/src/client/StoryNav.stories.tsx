import { RelativeTime } from "@primer/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type ComponentProps } from "react";
import { expect, userEvent, within } from "storybook/test";
import { anyStoryPath, navigate, useLocation } from "./router.tsx";
import { StorySidebar } from "./StoryNav.tsx";
import { MIXED, rendered } from "./stories/everyStory.ts";

const STORIES = MIXED.stories;

function Tree({ width = 300, ...sidebar }: Partial<ComponentProps<typeof StorySidebar>> & { width?: number }) {
  return (
    <div style={{ width }}>
      <StorySidebar stories={STORIES} story={null} search="" hrefOf={anyStoryPath} emptyWords="No stories yet." {...sidebar} />
    </div>
  );
}

/** As a page has it, following the query the search box writes. */
function FollowingTheUrl(sidebar: Partial<ComponentProps<typeof Tree>>) {
  return <Tree {...sidebar} search={useLocation().search} />;
}

/** Following the URL, with a way to move to a story, as `j` does on a story's page, keeping the search. */
function MovingOn(sidebar: Partial<ComponentProps<typeof Tree>>) {
  const [story, setStory] = useState<string | null>(null);
  return (
    <>
      <button onClick={() => setStory("components-button--primary")}>Move to a story</button>
      <FollowingTheUrl {...sidebar} story={story} />
    </>
  );
}

const meta = { title: "Parts/Story tree", component: Tree } satisfies Meta<typeof Tree>;
export default meta;
type Story = StoryObj<typeof meta>;

const when = ({ render }: (typeof STORIES)[number]) => render !== null && <RelativeTime date={new Date(render.renderedAt)} />;
const MOVED = rendered("widgets-button--primary", { state: "added" });

export const AsItStarts: Story = {};
export const OnAStory: Story = { args: { story: "components-button--primary" } };
export const AllOpen: Story = { args: { startOpen: true } };
export const Filtered: Story = { args: { search: "?q=button" } };
export const NothingMatches: Story = { args: { search: "?q=nothing-like-this" } };
export const Empty: Story = { args: { stories: [] } };
export const Renamed: Story = { args: { stories: [MOVED], renames: new Map([[MOVED.story, "components-button--primary"]]), startOpen: true } };
export const WideEnoughForStateAndDecision: Story = { args: { width: 600, startOpen: true } };
export const WideEnoughForEverything: Story = { args: { width: 900, startOpen: true, more: when } };
export const SearchCleared: Story = {
  render: (args) => <FollowingTheUrl {...args} />,
  // Loaded with a search, as a page with one in its URL is.
  beforeEach: () => {
    const was = window.location.href;
    navigate(`${window.location.pathname}?q=button`, { replace: true });
    return () => window.history.replaceState(null, "", was);
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Clear the search" }));
    const open = [...canvasElement.querySelectorAll('[aria-expanded="true"] .selfie-nav-name')].map(({ textContent }) => textContent);
    await expect(open).toEqual(["Components", "Pages"]);
  },
};
export const FoldedDuringASearch: Story = {
  render: (args) => <FollowingTheUrl {...args} />,
  beforeEach: SearchCleared.beforeEach,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const components = () => canvas.getByRole("button", { name: /^Components/ });
    // Folding a folder the search opened folds it, for this search.
    await userEvent.click(components());
    await expect(components()).toHaveAttribute("aria-expanded", "false");
    // Clearing the search leaves it as it was before the search, open, as a section starts.
    await userEvent.click(canvas.getByRole("button", { name: "Clear the search" }));
    await expect(components()).toHaveAttribute("aria-expanded", "true");
  },
};
export const MovedToDuringASearch: Story = {
  render: (args) => <MovingOn {...args} />,
  beforeEach: SearchCleared.beforeEach,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const components = () => canvas.getByRole("button", { name: /^Components/ });
    await userEvent.click(components());
    await expect(components()).toHaveAttribute("aria-expanded", "false");
    // Moving to a story in a folder folded during this search opens the way to it.
    await userEvent.click(canvas.getByRole("button", { name: "Move to a story" }));
    await expect(components()).toHaveAttribute("aria-expanded", "true");
  },
};
