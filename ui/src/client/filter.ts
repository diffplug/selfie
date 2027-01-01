// Which rows a filter shows, and where next and previous go. Pure, so a test needs no browser.
import { isApproved, isDecidable, isUndecided } from "selfie-store";
import type { BatchState } from "./hooks.ts";
import type { DecisionTarget, PixelDiff, RenderRow, SinceBaseRow } from "../shared/api.ts";
import { isLayoutOnly } from "../shared/hunks.ts";
import { NOTHING_REJECTED } from "./rejected.ts";
import { nameFromId, type namesOf } from "./storyTree.ts";

export const SHOW_OPTIONS = [
  ["all", "All differences"],
  ["undecided", "Needs a decision"],
  ["changed", "Changed"],
  ["layout", "Moved and spacing only"],
  ["added", "Added"],
  ["removed", "Removed"],
  ["failed", "Failed"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["unchanged", "Unchanged"],
  ["approved-earlier", "Approved earlier"],
  ["since-base", "Changed since the base, approved or not"],
] as const;

export type Show = (typeof SHOW_OPTIONS)[number][0];

export interface RowFilter {
  readonly text: string;
  readonly show: Show;
}

export const NO_FILTER: RowFilter = { text: "", show: "all" };

/** A changed row's diff, from its record, or null until that's had. */
export type DiffOf = (row: RenderRow) => PixelDiff | null;

const NO_DIFFS: DiffOf = () => null;

export const NO_ROWS: readonly RenderRow[] = [];

/**
 * What a Show needs of rows' diffs, which is only moved and spacing only's, so what's shown is worked out again as
 * records arrive only while that's what's shown.
 */
export const diffOfFor = (show: Show, { diffOf }: { readonly diffOf: DiffOf }): DiffOf => (show === "layout" ? diffOf : NO_DIFFS);

/**
 * What a filter needs beyond the rows: their diffs, for moved and spacing only, which stories read as rejected,
 * and what each is called, for the text, which is what its ID says unless the batch's `storyNames` say more.
 */
export interface RowFacts {
  readonly diffOf?: DiffOf;
  readonly rejected?: ReadonlySet<string>;
  readonly names?: ReturnType<typeof namesOf>;
}

function inShow(row: RenderRow, show: Show, { diffOf = NO_DIFFS, rejected = NOTHING_REJECTED }: RowFacts): boolean {
  switch (show) {
    case "all":
      return row.state !== "unchanged";
    case "undecided":
      // A rejection is someone's say on it, for now, so it waits on the agent and not on them.
      return isUndecided(row) && !rejected.has(row.story);
    case "rejected":
      return rejected.has(row.story);
    case "approved":
      return isDecidable(row.state) && isApproved(row);
    case "approved-earlier":
    case "since-base":
      return true;
    case "layout": {
      const diff = row.state === "changed" ? diffOf(row) : null;
      return diff !== null && isLayoutOnly(diff);
    }
    default:
      return row.state === show;
  }
}

/** Every word of the text must appear in the story's ID, title, or name, in any order, ignoring case. */
function matchesText({ story, title, name }: { readonly story: string; readonly title: string; readonly name: string }, text: string): boolean {
  const lowered = `${story} ${title} ${name}`.toLowerCase();
  return text.toLowerCase().split(/\s+/).filter(Boolean).every((word) => lowered.includes(word));
}

export const matchingStories = <Story extends { readonly story: string; readonly title: string; readonly name: string }>(stories: readonly Story[], text: string) =>
  stories.filter((entry) => matchesText(entry, text));

/** `diffOf` is only for moved and spacing only, which shows a row once its record is had. */
export function applyFilter(rows: readonly RenderRow[], { text, show }: RowFilter, facts: RowFacts = {}): RenderRow[] {
  const { names = nameFromId } = facts;
  return rows.filter((row) => inShow(row, show, facts) && matchesText({ story: row.story, ...names(row.story) }, text));
}

/** What these rows still wait on someone to approve, leaving out what's rejected, which nothing approves in bulk. */
export const undecidedIn = (rows: readonly RenderRow[], rejected: ReadonlySet<string> = NOTHING_REJECTED) => rows.filter((row) => isUndecided(row) && !rejected.has(row.story));

/** The rows a Show picks from: what differs, unless it asks for what's read separately, and then null until that's read. */
export const rowsFor = (show: Show, rows: readonly RenderRow[], { unchanged, approvedSince, sinceBase }: Pick<BatchState, "unchanged" | "approvedSince" | "sinceBase">): readonly RenderRow[] | null =>
  show === "unchanged" ? unchanged : show === "approved-earlier" ? (approvedSince?.rows ?? null) : show === "since-base" ? (sinceBase?.rows ?? null) : rows;

/** Why `rowsFor` has none for a Show, if what it asks for couldn't be read. */
export const readErrorFor = (show: Show, { readErrors }: Pick<BatchState, "readErrors">) =>
  show === "unchanged" ? readErrors.unchanged : show === "approved-earlier" ? readErrors.approvedSince : show === "since-base" ? readErrors.sinceBase : null;

/**
 * The batch's own row for the very image a row from another comparison shows, which is what a decision on it
 * goes to, or null if this batch has none to decide on, as when it was approved on another batch.
 */
export function decisionRowOf(row: RenderRow, rows: readonly RenderRow[]): RenderRow | null {
  const own = rows.find((candidate) => candidate.story === row.story);
  return own !== undefined && own.imageHash === row.imageHash && isDecidable(own.state) ? own : null;
}

/** Rows since a base, each with the decision the batch's own row for that image now has, so deciding shows at once. */
export function withDecisionsOf(since: readonly SinceBaseRow[], rows: readonly RenderRow[]): readonly SinceBaseRow[] {
  return since.map((row) => {
    const own = decisionRowOf(row, rows);
    return own === null || own.decision === row.decision ? row : { ...row, decision: own.decision };
  });
}

/**
 * What differs from what's approved, but not from the base: what the branch didn't change, and inherited from
 * a base where it was never approved. Null until what's changed since the base is read, or with no base.
 */
export function inheritedFrom({ base, rows: since }: { readonly base: unknown; readonly rows: readonly RenderRow[] }, rows: readonly RenderRow[]): readonly RenderRow[] | null {
  if (base === null) return null;
  const changed = new Set(since.map(({ story }) => story));
  return rows.filter((row) => row.state !== "unchanged" && !changed.has(row.story));
}

export const targetsOf = (rows: readonly RenderRow[]): DecisionTarget[] =>
  rows.map(({ story, imageHash, goldenHash }) => ({ story, imageHash, goldenHash }));

/** Where the keys go from a story. */
export interface StoryNavigation {
  readonly previous: string | null;
  readonly next: string | null;
  /** The story `next` goes to, to have its images ready if this page knows them. */
  readonly nextStory: string | null;
  /** Where deciding on this story goes, past what's decided, and around to what was passed over, or null if nothing else waits. */
  readonly nextUndecided: { readonly story: string; readonly href: string } | null;
  readonly list: string;
}

/**
 * Through `shown`, as the list beside a story's page has it, to the shown rows on either side of `story` by position in
 * `all`. `all` is every story `shown` could hold, in the order `shown` keeps, so a story a decision just took out of the
 * filter still has neighbors. `waits` is which of `all` deciding may go on to.
 */
export function navigationThrough<Row extends { readonly story: string }>(
  all: readonly Row[],
  shown: readonly Row[],
  story: string,
  hrefOf: (story: string) => string,
  list: string,
  waits: (row: Row) => boolean = () => false,
): StoryNavigation {
  const position = new Map(all.map((row, index) => [row.story, index]));
  const here = position.get(story) ?? -1;
  let previous: string | null = null;
  let next: string | null = null;
  for (const row of shown) {
    const at = position.get(row.story) ?? -1;
    if (at < here) previous = row.story;
    else if (at > here) {
      next = row.story;
      break;
    }
  }
  const undecided = nextWaiting(all, story, waits);
  return {
    previous: previous === null ? null : hrefOf(previous),
    next: next === null ? null : hrefOf(next),
    nextStory: next,
    nextUndecided: undecided === null ? null : { story: undecided, href: hrefOf(undecided) },
    list,
  };
}

/** The first story after this one that `waits`, going on from the end to the start, and never this one, which is being decided. */
export function nextWaiting<Row extends { readonly story: string }>(all: readonly Row[], story: string, waits: (row: Row) => boolean): string | null {
  const after = all.findIndex((row) => row.story === story) + 1;
  const found = [...all.slice(after), ...all.slice(0, after)].find((row) => row.story !== story && waits(row));
  return found?.story ?? null;
}

/**
 * Keeps the objects of rows that haven't changed, so a screen memoizing by row re-renders only what
 * did. A batch's images never change, so its hashes and its decision are all that can.
 */
export function reuseRows(previous: readonly RenderRow[], next: readonly RenderRow[]): readonly RenderRow[] {
  const known = new Map(previous.map((row) => [row.story, row]));
  return next.map((row) => {
    const old = known.get(row.story);
    const same =
      old !== undefined &&
      old.imageHash === row.imageHash &&
      old.goldenHash === row.goldenHash &&
      old.decision?.decision === row.decision?.decision &&
      old.decision?.actor === row.decision?.actor &&
      old.decision?.at === row.decision?.at;
    return same ? old : row;
  });
}

/** A filter as the query of a URL, so going back and reloading both keep it. */
export function filterQuery({ text, show }: RowFilter): string {
  const params = new URLSearchParams();
  if (text !== "") params.set("q", text);
  if (show !== "all") params.set("show", show);
  const query = params.toString();
  return query === "" ? "" : `?${query}`;
}

export const showQuery = (show: Show) => filterQuery({ ...NO_FILTER, show });

export function parseFilter(search: string): RowFilter {
  const params = new URLSearchParams(search);
  const show = params.get("show");
  return {
    text: params.get("q") ?? "",
    show: SHOW_OPTIONS.some(([value]) => value === show) ? (show as Show) : "all",
  };
}
