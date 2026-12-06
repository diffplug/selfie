import { describe, expect, test } from "vitest";
import type { ListedStory, RenderRow } from "../src/shared/api.ts";
import { findRenames } from "../src/shared/renames.ts";
import { applyFilter, navigationThrough, type Show } from "../src/client/filter.ts";
import { batchLists, buildStoryTree, inTreeOrder, isOpen, nameFromId, isSection, openedAround, shownBatch, storiesIn, visibleRows, type StoryFolder } from "../src/client/storyTree.ts";

const story = (title: string, name: string): ListedStory => ({ story: `${title}--${name}`.toLowerCase(), title, name, render: null });
const ALL_OPEN = () => true;
/** Open but for these. */
const closing = (...paths: string[]) => isOpen(new Map(paths.map((path) => [path, false])), true);
const labels = (nodes: ReturnType<typeof visibleRows>) => nodes.map((row) => `${" ".repeat(row.depth)}${row.kind === "folder" ? row.name : row.entry.name}`);

const STORIES = [story("Screens/Accept", "Ready"), story("Screens/Accept", "Dark"), story("Screens/Batch", "Empty"), story("Alone", "One"), story("A/B/C", "Deep")];

test("nests by title, keeping the Storybook's order", () => {
  expect(labels(visibleRows(buildStoryTree(STORIES), ALL_OPEN))).toEqual(["Screens", " Accept", "  Ready", "  Dark", " Batch", "  Empty", "Alone", " One", "A", " B", "  C", "   Deep"]);
});

test("puts a later story in the folder an earlier one made, where that folder first came", () => {
  const tree = buildStoryTree([story("B", "One"), story("A", "Two"), story("B", "Three")]);
  expect(labels(visibleRows(tree, ALL_OPEN))).toEqual(["B", " One", " Three", "A", " Two"]);
});

test("a story with no title sits at the top", () => {
  expect(labels(visibleRows(buildStoryTree([story("", "Plain")]), ALL_OPEN))).toEqual(["Plain"]);
});

test("a closed folder hides what's inside it, however deep, and stays itself", () => {
  const tree = buildStoryTree(STORIES);
  expect(labels(visibleRows(tree, closing("Screens/Accept")))).toEqual(["Screens", " Accept", " Batch", "  Empty", "Alone", " One", "A", " B", "  C", "   Deep"]);
  expect(labels(visibleRows(tree, closing("Screens")))).toEqual(["Screens", "Alone", " One", "A", " B", "  C", "   Deep"]);
});

test("counts what's inside a folder, however deep", () => {
  const [screens] = buildStoryTree(STORIES) as StoryFolder[];
  expect(storiesIn(screens!).map(({ name }) => name)).toEqual(["Ready", "Dark", "Empty"]);
});

test("only a top-level folder of folders is a section", () => {
  const [screens, alone, deep] = buildStoryTree(STORIES) as StoryFolder[];
  expect(isSection(screens!, 0)).toBe(true);
  expect(isSection(alone!, 0)).toBe(false);
  expect(isSection(deep!, 1)).toBe(false);
});

test("starts with only the top-level sections open, as Storybook does", () => {
  const tree = buildStoryTree([story("Screens/Accept", "Ready"), story("Screens/Batch", "Empty"), story("Alone", "One")]);
  expect(labels(visibleRows(tree, isOpen(new Map(), false)))).toEqual(["Screens", " Accept", " Batch", "Alone"]);
});

test("a folder someone opened or closed stays so, a section too, and the rest are as they start", () => {
  const tree = buildStoryTree([story("Screens/Accept", "Ready"), story("Screens/New", "Empty"), story("Alone", "One")]);
  const chosen = new Map([["Screens", false], ["Alone", true]]);
  expect(labels(visibleRows(tree, isOpen(chosen, false)))).toEqual(["Screens", "Alone", " One"]);
  expect(labels(visibleRows(tree, isOpen(new Map([["Screens/Accept", true]]), false)))).toEqual(["Screens", " Accept", "  Ready", " New", "Alone"]);
});

test("opens the way to a story, and leaves the rest as they were", () => {
  const chosen = new Map([["A", false], ["A/B", false], ["A/B/C", false], ["D", false]]);
  expect([...openedAround(chosen, story("A/B", "One"))]).toEqual([["A", true], ["A/B", true], ["A/B/C", false], ["D", false]]);
  expect(openedAround(chosen, undefined)).toBe(chosen);
});

test("names a story from its ID when nothing else says", () => {
  expect(nameFromId("screens-accept--ready-now")).toEqual({ title: "Screens Accept", name: "Ready Now" });
  expect(nameFromId("plain")).toEqual({ title: "", name: "Plain" });
});

describe("a batch's differences", () => {
  const row = (story: string, state: string) => ({ story, state, decision: null }) as never;
  const batch = { id: "r", startedAt: 1 } as never;
  const stories = (rows: never[], storyNames: never[] = []) => batchLists({ batch, storyNames }, rows, rows, new Map()).stories.map(({ story }) => story);

  test("are in the Storybook's order, then by ID where it doesn't say", () => {
    const named = [{ story: "z", title: "Z", name: "Z" }, { story: "m", title: "M", name: "M" }] as never[];
    expect(stories([row("a", "changed"), row("m", "changed"), row("z", "changed")], named)).toEqual(["z", "m", "a"]);
  });

  test("have a renamed story once, under its new name, or its old one when the new one isn't listed", () => {
    const rows = [row("added", "added"), row("old", "removed")];
    const listed = (shown: never[]) => batchLists({ batch, storyNames: [] }, rows, shown, new Map([["added", "old"]])).stories.map(({ story }) => story);
    expect(listed(rows)).toEqual(["added"]);
    expect(listed([rows[1]!])).toEqual(["old"]);
  });
});

test("reads from the top of the tree, where a later story joins the folder an earlier one made", () => {
  const stories = [story("B", "One"), story("A", "Two"), story("B", "Three")];
  expect(inTreeOrder(stories).map(({ name }) => name)).toEqual(["One", "Three", "Two"]);
});

describe("next and previous", () => {
  const rows = ["a", "b", "c", "d"].map((story) => ({ story }));
  const through = (shown: typeof rows, story: string) => navigationThrough(rows, shown, story, (name) => `/${name}`, "/");

  test("go through what's shown", () => {
    expect(through(rows, "b")).toMatchObject({ previous: "/a", next: "/c", nextStory: "c", position: "2 of 4" });
  });

  test("still have neighbors for a story a decision just took out of the filter", () => {
    expect(through([rows[0]!, rows[2]!], "b")).toMatchObject({ previous: "/a", next: "/c" });
  });
});

describe("next and previous through a batch's list", () => {
  const row = (story: string, state: RenderRow["state"], hash: string, overrides: Partial<RenderRow> = {}): RenderRow => ({
    story,
    state,
    imageHash: state === "removed" ? null : hash.repeat(64),
    goldenHash: state === "added" ? null : hash.repeat(64),
    failure: null,
    decision: null,
    goldenStorybookUrl: null,
    goldenViewport: null,
    ...overrides,
  });
  const approved = { decision: { decision: "approved", actor: "me", at: 1 } } as const;
  const batch = { id: "r", startedAt: 1 } as never;
  const named = (...stories: string[]) => stories.map((story) => ({ story, ...nameFromId(story) }));

  /** The list as the sidebar draws it, and next and previous from each story of `from`, as a batch's pages have them. */
  function through(rows: readonly RenderRow[], show: Show, storyNames: ReturnType<typeof named>, from: readonly string[] = []) {
    const { all, stories } = batchLists({ batch, storyNames }, rows, applyFilter(rows, { text: "", show }), findRenames(rows));
    const listed = inTreeOrder(stories).map(({ story }) => story);
    const go = (story: string) => {
      const { previous, next, position } = navigationThrough(all, stories, story, (name) => name, "/");
      return { previous, next, position };
    };
    return { listed, from: Object.fromEntries([...listed, ...from].map((story) => [story, go(story)])) };
  }

  /** Next and previous along `listed`, as reading the list down and up would go. */
  const alongTheList = (listed: readonly string[]) =>
    Object.fromEntries(listed.map((story, at) => [story, { previous: listed[at - 1] ?? null, next: listed[at + 1] ?? null, position: `${at + 1} of ${listed.length}` }]));

  // A component renamed: each story added under the new name and removed under the old, with the same images.
  const renamed = [row("new-button--a", "added", "a", approved), row("new-button--b", "added", "b", approved), row("old-button--a", "removed", "a"), row("old-button--b", "removed", "b")];

  test("reach the old name of a rename once its new name is decided and out of the list", () => {
    const { listed, from } = through(renamed, "undecided", named("new-button--a", "new-button--b"), ["new-button--b"]);
    expect(listed).toEqual(["old-button--a", "old-button--b"]);
    expect(from).toMatchObject(alongTheList(listed));
    expect(from["new-button--b"]).toMatchObject({ previous: null, next: "old-button--a" });
  });

  test("go down the list where it has the old name of a rename between others", () => {
    const rows = [row("alpha--x", "removed", "c"), ...renamed.map((each) => ({ ...each, decision: null })), row("zeta--x", "removed", "d")];
    const { listed, from } = through(rows, "removed", named("new-button--a", "new-button--b"));
    expect(listed).toEqual(["alpha--x", "old-button--a", "old-button--b", "zeta--x"]);
    expect(from).toEqual(alongTheList(listed));
  });

  test("keep a folder where it was as a decision narrows the list", () => {
    const storyNames = [{ story: "b--one", title: "B", name: "One" }, { story: "a--two", title: "A", name: "Two" }, { story: "b--three", title: "B", name: "Three" }];
    const rows = [row("b--one", "changed", "a", approved), row("a--two", "changed", "b"), row("b--three", "changed", "c")];
    const { listed, from } = through(rows, "undecided", storyNames, ["b--one"]);
    expect(listed).toEqual(["b--three", "a--two"]);
    expect(from).toMatchObject(alongTheList(listed));
    expect(from["b--one"]).toMatchObject({ previous: null, next: "b--three" });
  });
});

describe("a story's page", () => {
  const opened = { story: "a", batchId: "first" };

  test("keeps the batch it opened on when a newer one renders the story", () => {
    expect(shownBatch(opened, "a", "second")).toBe(opened);
  });

  test("keeps the batch it opened on when nothing at HEAD has rendered the story", () => {
    expect(shownBatch(opened, "a", null)).toBe(opened);
  });

  test("takes another story's newest when someone moves to it", () => {
    expect(shownBatch(opened, "b", "second")).toEqual({ story: "b", batchId: "second" });
    expect(shownBatch(opened, "b", null)).toEqual({ story: "b", batchId: null });
  });

  test("takes the first render to come of a story it had none of", () => {
    const unrendered = { story: "a", batchId: null };
    expect(shownBatch(unrendered, "a", null)).toBe(unrendered);
    expect(shownBatch(unrendered, "a", "first")).toEqual(opened);
  });
});
