import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type { OpenPullRequest, RenderProgress, ReviewedBatch, ReviewsView, StoriesView } from "../shared/api.ts";
import { RequestError } from "./api.ts";
import { Checklist } from "./Checklist.tsx";
import { Reviews } from "./Reviews.tsx";
import { anyStoryPath, navigate } from "./router.tsx";
import type { RenderingState } from "./hooks.ts";
import { NOTHING_REJECTED } from "./rejected.ts";
import { RenderingStatus, StoriesLayout, StoriesOverview } from "./StoriesScreen.tsx";
import { MIXED, rendered, rendering, setupOf, unrendered, view } from "./stories/everyStory.ts";
import { BATCH_ID, OTHER_BATCH_ID, SHA } from "./stories/fixtures.ts";
import { moveRendered } from "./stories/storyPage.tsx";

function StoriesScreen({
  view: shown,
  search,
  renders,
  progress = null,
  now = 0,
  reviews,
  stale = null,
}: {
  view: StoriesView;
  search: string;
  renders: RenderingState;
  /** Why the list couldn't be read again, since `view` was read. */
  stale?: RequestError | null;
  progress?: RenderProgress | null;
  now?: number;
  /** In the cloud, what's up for review, in place of where a checkout stands. */
  reviews?: ReviewsView;
}) {
  return (
    <StoriesLayout view={shown} stale={stale} rejected={NOTHING_REJECTED} story={null} search={search} navigation={null}>
      <RenderingStatus renders={renders} progress={progress} now={now} />
      <StoriesOverview view={shown} standing={reviews === undefined ? <Checklist view={shown} renders={renders} /> : <Reviews reviews={reviews} />} />
    </StoriesLayout>
  );
}

const screens = { title: "Pages/Every story", component: StoriesScreen } satisfies Meta<typeof StoriesScreen>;
export default screens;
type Story = StoryObj<typeof screens>;

const FAILED = new RequestError("render-failed", "That didn't render: Docker is unavailable.");

export const SomeRendered: Story = { args: { view: MIXED, search: "", renders: rendering() } };
const NOT_RENDERED = [unrendered("components-button--primary"), unrendered("components-button--secondary")];
const NOT_BUILT = { storybookUrl: null, canRender: false, newestBatchId: null, setup: setupOf({ storybookDir: "ui/storybook-static", buildCommand: "pnpm --filter ui build-storybook" }) };
export const NoCommits: Story = { args: { view: view([], { ...NOT_BUILT, head: null }), search: "", renders: rendering({ can: false }) } };
export const NoBuiltStorybook: Story = { args: { view: view([], NOT_BUILT), search: "", renders: rendering({ can: false }) } };
// The checklist asks for something done in a terminal, and whoever stops `selfie ui` to do it there is told the page can't move on.
export const NoBuiltStorybookAndTheServerGone: Story = {
  args: { view: view([], NOT_BUILT), search: "", renders: rendering({ can: false }), stale: new RequestError("unreachable", "Can't reach the Selfie server. Is selfie ui still running?") },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("This may be out of date")).toBeVisible();
    await expect(canvas.getByText("Can't reach the Selfie server. Is selfie ui still running?")).toBeVisible();
    await expect(canvas.getByRole("list", { name: "Where this commit stands" })).toBeVisible();
  },
};
export const NoStories: Story = { args: { view: view([], { newestBatchId: null, canRender: false }), search: "", renders: rendering({ can: false }) } };
export const BuiltBeforeThisCommit: Story = { args: { view: view(NOT_RENDERED, { newestBatchId: null, setup: setupOf({ builtBeforeHead: true }) }), search: "", renders: rendering() } };
export const StaleBuild: Story = {
  args: { view: view(NOT_RENDERED, { canRender: false, newestBatchId: null, setup: setupOf({ staleBuild: true, uncommitted: ["src/button.tsx"] }) }), search: "", renders: rendering({ can: false }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Rebuild before rendering")).toBeVisible();
    await expect(canvas.getByText("npx selfie.dev --no-build")).toBeVisible();
    await expect(canvas.getByText("src/button.tsx")).toBeVisible();
    await expect(canvas.getByText(/Approvals still count from/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /^Render/ })).toBeNull();
  },
};
export const DetachedHead: Story = { args: { view: view(NOT_RENDERED, { newestBatchId: null, branch: null }), search: "", renders: rendering() } };
export const NothingRendered: Story = { args: { view: view(NOT_RENDERED, { newestBatchId: null }), search: "", renders: rendering() } };
// Rendering the first story opens its page, but not over another story someone opened while it rendered.
let firstRendered: (batchId: string | null) => void = () => undefined;
export const FirstRenderedAfterOpeningAnother: Story = {
  args: { view: view(NOT_RENDERED, { newestBatchId: null }), search: "", renders: rendering({ render: () => new Promise<string | null>((resolve) => (firstRendered = resolve)) }) },
  play: async ({ canvasElement }) => {
    const renderFirst = within(canvasElement).getByRole("button", { name: "Render Components / Button / Primary" });
    const asked = window.location.href;
    await userEvent.click(renderFirst);
    firstRendered(BATCH_ID);
    await waitFor(() => expect(window.location.pathname).toBe(anyStoryPath("components-button--primary")));
    window.history.replaceState(null, "", asked);
    await userEvent.click(renderFirst);
    // As the list's link to it does.
    navigate(anyStoryPath("components-button--secondary"));
    firstRendered(BATCH_ID);
    await moveRendered();
    expect(window.location.pathname).toBe(anyStoryPath("components-button--secondary"));
    window.history.replaceState(null, "", asked);
  },
};
export const NothingRenderedNatively: Story = { args: { view: view(NOT_RENDERED, { newestBatchId: null, setup: setupOf({ usesDocker: false }) }), search: "", renders: rendering() } };
export const NothingRenderedWithUncommittedChanges: Story = {
  args: { view: view(NOT_RENDERED, { newestBatchId: null, setup: setupOf({ uncommitted: ["src/Button.tsx", "src/Card.tsx", "storybook-static/", "README.md", "package.json"] }) }), search: "", renders: rendering() },
};
export const OnlyWhatsRendered: Story = { args: { view: view([rendered("components-card--default")], { storybookUrl: null, canRender: false, setup: null }), search: "", renders: rendering({ can: false }) } };
export const RenderingTheRest: Story = { args: { view: MIXED, search: "", renders: rendering({ rendering: 3 }) } };

// A render that took 10 seconds to get to its first story, at some moment since it was asked for.
const ASKED = 1_000_000;
const FIRST_STORY = ASKED + 10_000;
const renderingAll = (finished: number, firstStoryStartedAtMs: number | null, now: number): Story => ({
  args: { view: MIXED, search: "", renders: rendering({ rendering: 568 }), progress: { total: 568, finished, startedAtMs: ASKED, firstStoryStartedAtMs }, now },
});
export const RenderingBeforeTheFirstStory = renderingAll(0, null, ASKED + 4_000);
export const RenderingWithAnEstimate = renderingAll(120, FIRST_STORY, FIRST_STORY + 54_000);
export const RenderingAndSavingTheBatch = renderingAll(568, FIRST_STORY, FIRST_STORY + 251_000);
export const RenderFailed: Story = { args: { view: MIXED, search: "", renders: rendering({ error: FAILED }) } };
export const Dark: Story = { args: { view: MIXED, search: "", renders: rendering() }, parameters: { colorMode: "night" } };

// In the cloud, where nobody renders: what's up for review, in place of where this commit stands.
const pull = (number: number, title: string, branch: string, headSha: string, more: Partial<OpenPullRequest> = {}): OpenPullRequest => ({
  number,
  title,
  url: `https://github.com/diffplug/selfie/pull/${number}`,
  branch,
  headSha,
  fromFork: false,
  draft: false,
  ...more,
});
const [SITE, HUNKS, HUNKS_NEWER] = ["696ebed7adb57bc1531ffdcca24e06d50661890f", "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d", "5d6e7f8091a2b3c4d1a2b3c4d5e6f708192a3b4c"];
const MAIN: ReviewsView["defaultBranch"] = { branch: "main", batch: { id: BATCH_ID, gitSha: SHA, status: { state: "success", description: "143 stories match what's approved" } } };
const batchOf = (gitSha: string, state: "pending" | "failure", description: string): ReviewedBatch => ({ id: OTHER_BATCH_ID, gitSha, status: { state, description } });
const inTheCloud = (reviews: ReviewsView): Story => ({ args: { view: view(MIXED.stories, { canRender: false, setup: null }), search: "", renders: rendering({ can: false }), reviews } });
export const InTheCloud = inTheCloud({
  defaultBranch: MAIN,
  pullRequests: [
    { pullRequest: pull(102, "Review selfie.dev and the sign-in page as stories", "site-stories", SITE), batch: batchOf(SITE, "pending", "7 added by this branch, and 124 inherited from main, waiting for approval") },
    {
      pullRequest: pull(99, "Draw a hunk's outline thicker where it's small, so a one-pixel change can be found at a glance in a big image", "hunk-outline", HUNKS_NEWER, { draft: true }),
      batch: batchOf(HUNKS, "failure", "1 story failed"),
    },
    { pullRequest: pull(97, "Say what a delta is in the glossary", "docs", HUNKS), batch: null },
    { pullRequest: pull(96, "Bump Primer", "main", HUNKS, { fromFork: true }), batch: null },
  ],
});
export const InTheCloudWithNoPullRequests = inTheCloud({ defaultBranch: MAIN, pullRequests: [] });
export const InTheCloudWithoutGitHub = inTheCloud({ defaultBranch: MAIN, pullRequests: null });
export const InTheCloudBeforeAnyBatch = inTheCloud({ defaultBranch: { branch: "main", batch: null }, pullRequests: [] });
export const InTheCloudDark: Story = { ...InTheCloud, parameters: { colorMode: "night" } };
