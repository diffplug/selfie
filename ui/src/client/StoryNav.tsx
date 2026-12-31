// The tree of stories at the left, nested as Storybook's sidebar does them, beside whatever's on the right.
import { AlertIcon, SearchIcon, XCircleFillIcon } from "@primer/octicons-react";
import { BookmarkHollowIcon, ChevronSmallDownIcon, ChevronSmallRightIcon, ComponentIcon, FolderIcon } from "@storybook/icons";
import { Button, PageLayout, Stack, Text, TextInput, VisuallyHidden } from "@primer/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ListedStory } from "../shared/api.ts";
import { filterQuery, matchingStories, parseFilter } from "./filter.ts";
import { useHotkeys } from "./hooks.ts";
import { plural } from "../shared/plural.ts";
import { followLink, navigate } from "./router.tsx";
import { buildStoryTree, inTreeOrder, isOpen, isSection, openedAround, storiesIn, visibleRows, type StoryFolder } from "./storyTree.ts";
import { DecisionLabel, renamedWords, StateLabel, StateMark } from "./words.tsx";

/** Indents a row by how deep it is, as the Storybook's sidebar does. */
const indented = (depth: number) => ({ paddingLeft: `calc(var(--base-size-8) + ${depth} * var(--base-size-16))` });

function StoryRow({ entry, depth, href, current, renamedFrom, more }: { entry: ListedStory; depth: number; href: string; current: boolean; renamedFrom: string | undefined; more: ReactNode }) {
  const link = useRef<HTMLAnchorElement>(null);
  // What the render can't be relied on for, in words, or nothing if it can.
  const { render } = entry;
  const caveats = render === null ? "" : [render.dirty && "Uncommitted changes", render.fromHostedStorybook === false && "From another built Storybook"].filter(Boolean).join(", ");
  useEffect(() => {
    if (current) link.current!.scrollIntoView({ block: "nearest" });
  }, [current]);
  return (
    <li>
      <a ref={link} className="selfie-nav-row" style={indented(depth)} href={href} data-story={entry.story} title={entry.story} aria-current={current ? "page" : undefined} onClick={(event) => followLink(event, href)}>
        <BookmarkHollowIcon className="selfie-tree-icon" data-kind="story" />
        <span className="selfie-nav-name">{entry.name}</span>
        {entry.render === null ? (
          <VisuallyHidden>, not rendered</VisuallyHidden>
        ) : (
          <>
            {caveats !== "" && (
              <span className="selfie-nav-caveat" title={caveats}>
                <AlertIcon size={12} />
                <VisuallyHidden>{caveats}</VisuallyHidden>
              </span>
            )}
            <span className="selfie-nav-compact">
              <StateMark state={entry.render.state} renamedFrom={renamedFrom} />
            </span>
            <span className="selfie-nav-details">
              <span className="selfie-nav-col" title={renamedFrom === undefined ? undefined : renamedWords(renamedFrom)}>
                {renamedFrom !== undefined ? "Renamed" : <StateLabel state={entry.render.state} />}
              </span>
              <span className="selfie-nav-col">
                <DecisionLabel row={{ ...entry.render, story: entry.story }} />
              </span>
            </span>
            {more !== undefined && <span className="selfie-nav-more">{more}</span>}
          </>
        )}
      </a>
    </li>
  );
}

function FolderRow({ folder, depth, open, onToggle }: { folder: StoryFolder; depth: number; open: boolean; onToggle: () => void }) {
  const stories = storiesIn(folder);
  const rendered = stories.filter(({ render }) => render !== null).length;
  const section = isSection(folder, depth);
  const isComponent = folder.children.every((child) => child.kind === "story");
  const Icon = isComponent ? ComponentIcon : FolderIcon;
  return (
    <li>
      <button type="button" className="selfie-nav-row" style={indented(depth)} aria-expanded={open} onClick={onToggle}>
        {open ? <ChevronSmallDownIcon /> : <ChevronSmallRightIcon />}
        {!section && <Icon className="selfie-tree-icon" data-kind={isComponent ? "component" : "folder"} />}
        <span className={section ? "selfie-nav-name selfie-tree-section" : "selfie-nav-name"}>{folder.name}</span>
        <span className="selfie-muted selfie-small" title={`${rendered.toLocaleString()} of ${plural(stories.length, "story", "stories")} rendered`}>
          {rendered.toLocaleString()}/{stories.length.toLocaleString()}
        </span>
      </button>
    </li>
  );
}

interface TreeProps {
  readonly stories: readonly ListedStory[];
  readonly story: string | null;
  readonly search: string;
  readonly hrefOf: (story: string, query: string) => string;
  /** Whichever story here took over from a removed one. */
  readonly renames?: ReadonlyMap<string, string> | undefined;
  /** For a short list that's there to be gone through, rather than Storybook's whole sidebar. */
  readonly startOpen?: boolean | undefined;
  /** What else to say of a story, once the sidebar is dragged wide enough. */
  readonly more?: ((entry: ListedStory) => ReactNode) | undefined;
}

export function StorySidebar({ emptyWords, stories, story, search, hrefOf, renames, startOpen = false, more }: TreeProps & { emptyWords: string }) {
  const filter = useMemo(() => parseFilter(search), [search]);
  const filtering = filter.text !== "";
  const input = useRef<HTMLInputElement>(null);
  // In the order the tree of all of them reads, so narrowing it never moves a folder.
  const shown = useMemo(() => matchingStories(inTreeOrder(stories), filter.text), [stories, filter.text]);
  const tree = useMemo(() => buildStoryTree(shown), [shown]);
  const entry = stories.find((candidate) => candidate.story === story);
  // Here, where it outlasts a search that matches nothing.
  const [chosen, setChosen] = useState(() => openedAround(new Map(), entry));
  // A filter means looking for something, so nothing it found stays folded away, but for a folder someone folded
  // during this search, which leaves what they chose before it as it was.
  const [chosenInSearch, setChosenInSearch] = useState<ReadonlyMap<string, boolean>>(new Map());
  // Whatever moves to a story opens the way to it, during this render so it's there to scroll to, and in a search too.
  const [shownFor, setShownFor] = useState(story);
  if (shownFor !== story) {
    setShownFor(story);
    setChosen(openedAround(chosen, entry));
    setChosenInSearch(openedAround(chosenInSearch, entry));
  }
  const [searchedFor, setSearchedFor] = useState(filter.text);
  if (searchedFor !== filter.text) {
    setSearchedFor(filter.text);
    setChosenInSearch(new Map());
  }
  const open = useMemo(
    () => (filtering ? (folder: StoryFolder) => chosenInSearch.get(folder.path) ?? true : isOpen(chosen, startOpen)),
    [filtering, chosenInSearch, chosen, startOpen],
  );
  const toggle = (folder: StoryFolder, depth: number) =>
    (filtering ? setChosenInSearch : setChosen)((previous) => new Map(previous).set(folder.path, !open(folder, depth)));
  const rows = useMemo(() => visibleRows(tree, open), [tree, open]);
  // Stays on this page, with whatever else the query says.
  const setText = (text: string) => navigate(`${window.location.pathname}${filterQuery({ ...filter, text })}`, { replace: true });
  useHotkeys({ "/": () => input.current?.focus() });
  return (
    <nav aria-label="Stories" className="selfie-nav">
      <TextInput
        ref={input}
        block
        aria-label="Filter stories"
        leadingVisual={SearchIcon}
        value={filter.text}
        placeholder="Press / to search"
        onChange={(event) => setText(event.target.value)}
        trailingAction={
          filtering ? (
            <TextInput.Action
              icon={XCircleFillIcon}
              aria-label="Clear the search"
              onClick={() => {
                setText("");
                input.current?.focus();
              }}
            />
          ) : undefined
        }
      />
      {shown.length > 0 ? (
        <ul className="selfie-nav-tree">
          {rows.map((row) =>
            row.kind === "story" ? (
              <StoryRow key={row.entry.story} entry={row.entry} depth={row.depth} href={hrefOf(row.entry.story, search)} current={row.entry.story === story} renamedFrom={renames?.get(row.entry.story)} more={more?.(row.entry)} />
            ) : (
              <FolderRow key={row.path} folder={row} depth={row.depth} open={open(row, row.depth)} onToggle={() => toggle(row, row.depth)} />
            ),
          )}
        </ul>
      ) : filter.text === "" ? (
        <Text as="p" className="selfie-muted">
          {emptyWords}
        </Text>
      ) : (
        <Stack gap="condensed" align="start">
          <Text as="p" className="selfie-muted">
            Nothing matches this filter.
          </Text>
          <Button size="small" onClick={() => setText("")}>
            Clear the filter
          </Button>
        </Stack>
      )}
    </nav>
  );
}

// In numbers, since `width="medium"` came out at 256 or 296 from one render to the next, which moved
// everything beside it. Why wasn't pinned down: see docs/specs/cli.rationale.md -> Flakes.
const PANE_WIDTH = { min: "256px", default: "296px", max: "1400px" } as const;

/** Stories at the left and whatever's being looked at on the right, as in Storybook. */
export function StoryNavLayout({ children, emptyWords = "No stories yet.", ...tree }: TreeProps & { children: ReactNode; emptyWords?: string }) {
  return (
    <div className="selfie-stories">
      <PageLayout containerWidth="full" padding="none" columnGap="none" rowGap="none">
        <PageLayout.Pane className="selfie-stories-pane" position="start" sticky offsetHeader="var(--selfie-bar-height)" resizable width={PANE_WIDTH} divider="line" widthStorageKey="selfie-story-nav" aria-label="Stories">
          <StorySidebar {...tree} emptyWords={emptyWords} />
        </PageLayout.Pane>
        <PageLayout.Content padding="normal" width="full">
          <Stack gap="normal">{children}</Stack>
        </PageLayout.Content>
      </PageLayout>
    </div>
  );
}
