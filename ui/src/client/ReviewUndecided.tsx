// Where reviewing what's undecided starts: the first such story in the order the list has it, which
// is the order next and previous go through.
import { useMemo } from "react";
import type { BatchView } from "../shared/api.ts";
import { plural } from "../shared/plural.ts";
import { findRenames } from "../shared/renames.ts";
import { applyFilter, NO_FILTER, showQuery } from "./filter.ts";
import { AppLinkButton, storyPath } from "./router.tsx";
import { useRejected } from "./rejected.ts";
import { differingStories, inTreeOrder } from "./storyTree.ts";

export interface Undecided {
  readonly count: number;
  /** The first undecided story, in the `undecided` filter, or null if there's none. */
  readonly href: string | null;
}

export function undecidedIn(view: BatchView, rejected: ReadonlySet<string>): Undecided {
  const rows = applyFilter(view.rows, { ...NO_FILTER, show: "undecided" }, { rejected });
  const [first] = inTreeOrder(differingStories({ ...view, rows }, findRenames(view.rows)));
  return { count: rows.length, href: first === undefined ? null : storyPath(view.batch.id, first.story, showQuery("undecided")) };
}

export function useUndecided(view: BatchView): Undecided {
  const rejected = useRejected();
  return useMemo(() => undecidedIn(view, rejected), [view, rejected]);
}

export function ReviewUndecided({ undecided: { count, href } }: { undecided: Undecided }) {
  if (href === null) return null;
  return (
    <AppLinkButton variant="primary" href={href}>
      Review {plural(count, "undecided image")}
    </AppLinkButton>
  );
}
