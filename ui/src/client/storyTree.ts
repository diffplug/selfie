// Stories as Storybook's own sidebar nests them, by the path in each one's title. Pure, so a test
// needs no browser.
import type { ListedStory, BatchView, RenderRow } from "../shared/api.ts";

export interface StoryFolder {
  readonly kind: "folder";
  readonly name: string;
  /** The whole path, which is what makes a folder itself. */
  readonly path: string;
  readonly children: readonly StoryTreeNode[];
}

export interface StoryLeaf {
  readonly kind: "story";
  readonly entry: ListedStory;
}

export type StoryTreeNode = StoryFolder | StoryLeaf;

/** A row to draw, and how deep it is. */
export type StoryTreeRow = StoryTreeNode & { readonly depth: number };

/** Keeps the Storybook's order, where a folder comes where its first story does. */
export function buildStoryTree(stories: readonly ListedStory[]): readonly StoryTreeNode[] {
  interface Building {
    readonly kind: "folder";
    readonly name: string;
    readonly path: string;
    readonly children: (Building | StoryLeaf)[];
  }
  const root: Building = { kind: "folder", name: "", path: "", children: [] };
  const folders = new Map<string, Building>();
  for (const entry of stories) {
    let at = root;
    for (const name of entry.title.split("/").filter(Boolean)) {
      const path = at.path === "" ? name : `${at.path}/${name}`;
      let next = folders.get(path);
      if (next === undefined) {
        next = { kind: "folder", name, path, children: [] };
        folders.set(path, next);
        at.children.push(next);
      }
      at = next;
    }
    at.children.push({ kind: "story", entry });
  }
  return root.children;
}

/** The rows to draw, leaving out what's inside a closed folder. */
export function visibleRows(nodes: readonly StoryTreeNode[], open: (folder: StoryFolder, depth: number) => boolean, depth = 0): StoryTreeRow[] {
  return nodes.flatMap((node): StoryTreeRow[] => {
    const row = { ...node, depth };
    if (node.kind === "story" || !open(node, depth)) return [row];
    return [row, ...visibleRows(node.children, open, depth + 1)];
  });
}

/** Every story inside a folder, however deep. */
export const storiesIn = ({ children }: Pick<StoryFolder, "children">): readonly ListedStory[] =>
  children.flatMap((child) => (child.kind === "story" ? [child.entry] : storiesIn(child)));

/** Whether a folder only groups other folders, as a sidebar's top-level sections do. */
export const isSection = ({ children }: StoryFolder, depth: number) => depth === 0 && children.every((child) => child.kind === "folder");

/**
 * Whether a folder is open: as someone or moving to a story left it, or else as Storybook's sidebar starts, with only
 * the top-level sections open, unless everything starts open. So a folder nobody touched is as that says, whatever
 * the list held when it was first drawn.
 */
export const isOpen =
  (chosen: ReadonlyMap<string, boolean>, startOpen: boolean) =>
  (folder: StoryFolder, depth: number): boolean =>
    chosen.get(folder.path) ?? (startOpen || isSection(folder, depth));

/** What's chosen, with the folders a story is in opened, so it can be seen. */
export function openedAround(chosen: ReadonlyMap<string, boolean>, entry: ListedStory | undefined): ReadonlyMap<string, boolean> {
  if (entry === undefined) return chosen;
  const next = new Map(chosen);
  const names = entry.title.split("/").filter(Boolean);
  names.forEach((_, at) => next.set(names.slice(0, at + 1).join("/"), true));
  return next;
}

/** What a sidebar would call a story, from its ID alone, for when its built Storybook isn't kept. */
export function nameFromId(story: string): { readonly title: string; readonly name: string } {
  const [path = "", name = ""] = story.split("--");
  const words = (text: string) => text.split("-").filter(Boolean).map((word) => word[0]!.toUpperCase() + word.slice(1)).join(" ");
  return name === "" ? { title: "", name: words(path) } : { title: words(path), name: words(name) };
}

/** What a batch's Storybook calls a story, or else what its ID says. */
export function namesOf(storyNames: BatchView["storyNames"]): (story: string) => { readonly title: string; readonly name: string } {
  const names = new Map(storyNames.map(({ story, title, name }) => [story, { title, name }]));
  return (story) => names.get(story) ?? nameFromId(story);
}

/** Stories in the order a tree of them reads from the top, which is the order next and previous must go in. */
export function inTreeOrder(stories: readonly ListedStory[]): readonly ListedStory[] {
  return storiesIn({ children: buildStoryTree(stories) });
}

/**
 * A batch's list, of the rows a filter shows, with a renamed story there once, under its new name, and `all`, every story of
 * `source`, which places a story a decision just took out of the list. The list keeps the order the tree of all of them reads
 * in, so narrowing it never moves a folder, and next and previous go down it as it reads.
 */
export function batchLists({ batch, storyNames }: Pick<BatchView, "batch" | "storyNames">, source: readonly RenderRow[], shown: readonly RenderRow[], renames: ReadonlyMap<string, string>) {
  // In the Storybook's order, then by ID where it doesn't say, for the tree to nest.
  const order = new Map(storyNames.map(({ story }, at) => [story, at]));
  const names = namesOf(storyNames);
  const at = (story: string) => order.get(story) ?? order.size;
  const all = inTreeOrder(
    [...source]
      .sort((a, b) => at(a.story) - at(b.story) || a.story.localeCompare(b.story))
      .map(({ story, state, decision, imageHash }) => ({
        story,
        ...names(story),
        render: { batchId: batch.id, state, decision, imageHash, renderedAt: batch.startedAt, dirty: false, fromHostedStorybook: null },
      })),
  );
  const listed = new Set(shown.map(({ story }) => story));
  // An old name goes only if the name it went to is here to say so.
  const hidden = new Set(shown.flatMap(({ story }) => renames.get(story) ?? []));
  return { all, stories: all.filter(({ story }) => listed.has(story) && !hidden.has(story)) };
}

/** The batch a story's page shows, or null for a story it has no render of. */
export interface ShownBatch {
  readonly story: string;
  readonly batchId: string | null;
}

/**
 * Which batch a story's page shows, given the one it showed and the story's newest. It keeps the one it opened on
 * until someone moves to another story, so a newer render can't change an image under them. With no render, there's
 * no image to change, so it takes the first one to come. Unchanged, it's `shown` itself, so a page can hold it.
 */
export function shownBatch(shown: ShownBatch, story: string, newest: string | null): ShownBatch {
  return shown.story === story && (shown.batchId !== null || newest === null) ? shown : { story, batchId: newest };
}
