import { CheckIcon, QuestionIcon, XIcon } from "@primer/octicons-react";
import { Button, IconButton } from "@primer/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ComponentProps, ReactNode } from "react";
import { expect } from "storybook/test";
import type { ListedStory, RenderRow } from "../shared/api.ts";
import { Keys } from "./Keys.tsx";
import { navigationThrough, undecidedIn } from "./filter.ts";
import { NOTHING_REJECTED, RejectedContext } from "./rejected.ts";
import { approved, batchOf, PULL_REQUEST, rows, SHA, viewOf } from "./stories/fixtures.ts";
import { batchLists } from "./storyTree.ts";
import { Compared, InTopBar, Left, StoryBar, StorybookFacts, Subject, TopBar, Totals } from "./TopBar.tsx";

const meta = { title: "Parts/Top bar", parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** Bars one under another, each in its own words, and as wide as it says. */
function Bars({ bars }: { bars: readonly (readonly [string, ReactNode, number?])[] }) {
  return (
    <div className="selfie-story-bars">
      {bars.map(([words, bar, width]) => (
        <div key={words} style={width === undefined ? undefined : { width }}>
          <p className="selfie-muted selfie-small">{words}</p>
          <TopBar>{bar}</TopBar>
        </div>
      ))}
    </div>
  );
}

const CONTEXT = { head: SHA, branch: "topic", pullRequest: PULL_REQUEST };
const LOCAL = { ...CONTEXT, pullRequest: null };
const BATCH = batchOf({ branch: "topic" });
const NO_RENAMES: ReadonlyMap<string, string> = new Map();
const listOf = (differing: readonly RenderRow[]) => batchLists(viewOf(differing), differing, differing, NO_RENAMES).all;

/** Differing stories, the first `decided` of them mostly approved. */
const many = (count: number, decided: number): readonly RenderRow[] =>
  Array.from({ length: count }, (_, index) => {
    const story = `components-table--row-${String(index).padStart(4, "0")}`;
    if (index % 53 === 31) return rows.failed(story);
    return rows.changed(story, index < decided && index % 41 !== 17 ? approved() : {});
  });
/** As in `many`, every so often one that's rejected. */
const rejectedIn = (differing: readonly RenderRow[]): ReadonlySet<string> => new Set(differing.filter(({ decision }, index) => decision === null && index % 41 === 17).map(({ story }) => story));

function OnStory({ differing, at, context = CONTEXT, batch = BATCH }: { differing: readonly RenderRow[]; at: number; context?: ComponentProps<typeof Compared>["context"]; batch?: typeof BATCH }) {
  const stories: readonly ListedStory[] = listOf(differing);
  const hrefOf = (story: string) => `#${story}`;
  const rejected = rejectedIn(differing);
  return (
    <RejectedContext.Provider value={rejected}>
      <StoryBar
        subject={<Subject pullRequest={context?.pullRequest ?? null} branch={batch.branch} />}
        compared={<Compared batch={batch} context={context} />}
        left={<Left view={viewOf(differing)} undecided={undecidedIn(differing, rejected).length} />}
        stories={stories}
        story={stories[at]!.story}
        hrefOf={hrefOf}
        navigation={navigationThrough(stories, stories, stories[at]!.story, hrefOf, "")}
      />
      <InTopBar slot="actions">
        <Button variant="danger" leadingVisual={XIcon} trailingVisual={() => <Keys keys="r" />}>
          Reject
        </Button>
        <Button variant="primary" leadingVisual={CheckIcon} trailingVisual={() => <Keys keys="a" onPrimary />}>
          Approve
        </Button>
        <IconButton variant="invisible" icon={QuestionIcon} aria-label="Keyboard shortcuts" keybindingHint="?" />
      </InTopBar>
    </RejectedContext.Provider>
  );
}

function OnBatch({ differing, undecided, context = CONTEXT, batch = BATCH, base }: { differing: readonly RenderRow[]; undecided: number } & Partial<ComponentProps<typeof Compared>> & { batch?: typeof BATCH }) {
  const view = viewOf(differing);
  return (
    <RejectedContext.Provider value={NOTHING_REJECTED}>
      <InTopBar slot="facts">
        <Subject pullRequest={context?.pullRequest ?? null} branch={batch.branch} />
        <Compared batch={batch} context={context} base={base} />
        <Totals counts={view.counts} />
        <Left view={view} undecided={undecided} />
      </InTopBar>
    </RejectedContext.Provider>
  );
}

const FEW = [rows.changed("a--one"), rows.fresh("a--two"), rows.failed("b--one"), rows.removed("b--two")];
const DONE = [rows.changed("a--one", approved()), rows.fresh("a--two", approved())];
const LONG = { ...PULL_REQUEST, title: "Say that an account answers a request from another site with the arriving page, and that only a registered project counts usage" };

export const OnABatch: Story = {
  render: () => (
    <Bars
      bars={[
        ["With a pull request", <OnBatch differing={FEW} undecided={3} />],
        ["On your own machine, with uncommitted changes", <OnBatch differing={FEW} undecided={3} context={LOCAL} batch={{ ...BATCH, dirty: true }} />],
        ["Before the pull request is known", <OnBatch differing={FEW} undecided={3} context={null} />],
        ["No branch", <OnBatch differing={FEW} undecided={3} context={null} batch={{ ...BATCH, branch: null }} />],
        ["Compared with its base", <OnBatch differing={FEW} undecided={3} base={{ gitSha: "2".repeat(40), branch: "main" }} />],
        ["Nothing undecided, and one failed", <OnBatch differing={[...DONE, rows.failed("b--one")]} undecided={0} />],
        ["Everything approved", <OnBatch differing={DONE} undecided={0} />],
        ["Nothing differs", <OnBatch differing={[]} undecided={0} />],
        ["A long title", <OnBatch differing={FEW} undecided={3} context={{ ...CONTEXT, pullRequest: LONG }} />],
        ["900 pixels wide", <OnBatch differing={FEW} undecided={3} context={{ ...CONTEXT, pullRequest: LONG }} />, 900],
      ]}
    />
  ),
};

/** A square each while there's room, and then a line over all of them, with the squares around this one under it. */
export const OnAStory: Story = {
  render: () => (
    <Bars
      bars={[
        ["4 stories", <OnStory differing={FEW} at={1} />],
        ["20 stories", <OnStory differing={many(20, 8)} at={8} />],
        ["60 stories, at the start", <OnStory differing={many(60, 0)} at={0} />],
        ["60 stories, at the end", <OnStory differing={many(60, 59)} at={59} />],
        ["240 stories", <OnStory differing={many(240, 97)} at={97} />],
        ["2,000 stories, several to a pixel", <OnStory differing={many(2000, 1300)} at={1300} />],
        ["A long title", <OnStory differing={many(240, 97)} at={97} context={{ ...CONTEXT, pullRequest: LONG }} />],
        ["900 pixels wide", <OnStory differing={many(240, 97)} at={97} />, 900],
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    for (const strip of canvasElement.querySelectorAll(".selfie-strip")) {
      await expect(strip.querySelectorAll("[aria-current]")).toHaveLength(1);
      await expect(strip.querySelectorAll(".selfie-strip-squares a").length).toBeGreaterThanOrEqual(4);
    }
  },
};
export const OnAStoryDark: Story = { ...OnAStory, parameters: { colorMode: "night" } };

const SETUP = { storybookDir: "storybook-static", buildCommand: "npm run build-storybook", uncommitted: [], builtBeforeHead: false, staleBuild: false, usesDocker: true };
const VIEW = { head: SHA, branch: "ui-selfie", storybookUrl: "http://127.0.0.1:1/", setup: SETUP };
const SAYINGS: readonly ComponentProps<typeof StorybookFacts>["view"][] = [
  VIEW,
  { ...VIEW, branch: null },
  { ...VIEW, setup: { ...SETUP, uncommitted: ["src/Button.tsx"] } },
  { ...VIEW, setup: { ...SETUP, builtBeforeHead: true } },
  { ...VIEW, setup: { ...SETUP, staleBuild: true } },
  { ...VIEW, storybookUrl: null },
  { ...VIEW, head: null, storybookUrl: null },
];
export const OnEveryStory: Story = {
  render: () => (
    <ul>
      {SAYINGS.map((view, at) => (
        <li key={at}>
          <StorybookFacts view={view} />
        </li>
      ))}
    </ul>
  ),
};
