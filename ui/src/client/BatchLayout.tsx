// What every page of a batch sits in: the tree of what differs at the left, and the top bar saying what's compared.
import { useMemo, type ReactNode } from "react";
import type { BatchContext, BatchView } from "../shared/api.ts";
import { findRenames } from "../shared/renames.ts";
import { applyFilter, diffOfFor, matchingStories, navigationThrough, NO_FILTER, NO_ROWS, parseFilter, rowsFor, undecidedIn } from "./filter.ts";
import type { BatchState } from "./hooks.ts";
import { useRowDiffs } from "./records.ts";
import { batchPath, storyPath } from "./router.tsx";
import { StoryNavLayout } from "./StoryNav.tsx";
import { batchLists } from "./storyTree.ts";
import { Compared, InTopBar, Left, StoryBar, Subject, Totals } from "./TopBar.tsx";
import { NOTHING_REJECTED, useRejected } from "./rejected.ts";
import { describePixels } from "./words.tsx";

/** The tree shows what the page's Show says, and its own search does the text. Next and previous go through just that. */
export function useBatchTree(view: BatchView | null, read: Pick<BatchState, "unchanged" | "approvedSince" | "sinceBase">, search: string, story: string | null, rejected: ReadonlySet<string>) {
  const rows = view?.rows;
  const renames = useMemo(() => findRenames(rows ?? []), [rows]);
  const { show, text } = parseFilter(search);
  const source = rowsFor(show, rows ?? [], read) ?? NO_ROWS;
  const diffs = useRowDiffs(source);
  const diffOf = diffOfFor(show, diffs);
  const shownRows = useMemo(() => applyFilter(source, { ...NO_FILTER, show }, { diffOf, rejected }), [source, show, diffOf, rejected]);
  const { all, stories } = useMemo(() => (view === null ? { all: [], stories: [] } : batchLists(view, source, shownRows, renames)), [view, source, shownRows, renames]);
  const rowOf = useMemo(() => new Map(source.map((row) => [row.story, row])), [source]);
  // By the batch's own rows, since those are what a decision goes to (`decisionRowOf`), whichever comparison is shown.
  // What's rejected waits on the agent, unless it's what someone asked to go through.
  const waiting = useMemo(() => new Map(undecidedIn(rows ?? [], show === "rejected" ? NOTHING_REJECTED : rejected).map((row) => [row.story, row.imageHash])), [rows, show, rejected]);
  const navigation = useMemo(() => {
    if (view === null || story === null) return null;
    // Not `stories`, which leaves out a renamed story's old name, and that needs a decision of its own.
    const asked = new Set(shownRows.map((row) => row.story));
    const inReach = new Set(matchingStories(all.filter((entry) => asked.has(entry.story)), text));
    return navigationThrough(
      all,
      matchingStories(stories, text),
      story,
      (name) => storyPath(view.batch.id, name, search),
      batchPath(view.batch.id, search),
      (entry) => inReach.has(entry) && waiting.get(entry.story) === entry.render?.imageHash,
    );
  }, [view, all, stories, shownRows, waiting, text, story, search]);
  // The base, when what's shown is what changed since it, which the top bar then names.
  const base = show === "since-base" ? (read.sinceBase?.base ?? undefined) : undefined;
  return { renames, all, stories, rowOf, navigation, base, diffs };
}

export function BatchLayout({
  view,
  tree: { all, stories, renames, rowOf, navigation, base, diffs },
  story,
  search,
  context,
  children,
}: {
  view: BatchView;
  tree: ReturnType<typeof useBatchTree>;
  story: string | null;
  search: string;
  context: BatchContext | null;
  children: ReactNode;
}) {
  const rejected = useRejected();
  const undecided = useMemo(() => undecidedIn(view.rows, rejected).length, [view.rows, rejected]);
  const hrefOf = (name: string, query: string) => storyPath(view.batch.id, name, query);
  const subject = <Subject pullRequest={context?.pullRequest ?? null} branch={view.batch.branch} />;
  const compared = <Compared batch={view.batch} context={context} base={base} />;
  const left = <Left view={view} undecided={undecided} />;
  return (
    <StoryNavLayout
      stories={stories}
      story={story}
      search={search}
      hrefOf={hrefOf}
      renames={renames}
      startOpen
      emptyWords="Nothing differs."
      more={({ story: name }) => {
        const row = rowOf.get(name)!;
        const pixels = describePixels(diffs.diffOf(row));
        return (
          <span className="selfie-nav-col" data-size="wide" title={pixels} data-pending={diffs.pending(row) || undefined}>
            {row.state !== "failed" ? pixels : row.imageHash === null ? "No image" : "Failed"}
          </span>
        );
      }}
    >
      {story !== null && navigation !== null ? (
        <StoryBar subject={subject} compared={compared} left={left} stories={all} story={story} hrefOf={(name) => hrefOf(name, search)} navigation={navigation} />
      ) : (
        <InTopBar slot="facts">
          {subject}
          {compared}
          <Totals counts={view.counts} />
          {left}
        </InTopBar>
      )}
      {children}
    </StoryNavLayout>
  );
}
