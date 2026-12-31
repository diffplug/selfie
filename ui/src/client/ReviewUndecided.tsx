// Where reviewing what's undecided starts: the first such story in the order the list has it, which
// is the order next and previous go through.
import { useMemo } from "react";
import type { BatchView, RenderRow } from "../shared/api.ts";
import { plural } from "../shared/plural.ts";
import { findRenames } from "../shared/renames.ts";
import { showQuery, undecidedIn } from "./filter.ts";
import { AppLinkButton, storyPath } from "./router.tsx";
import { useRejected } from "./rejected.ts";
import { batchLists } from "./storyTree.ts";

export interface Undecided {
  readonly rows: readonly RenderRow[];
  /** The first undecided story, in the `undecided` filter, or null if there's none. */
  readonly href: string | null;
}

export function useUndecided(view: BatchView): Undecided {
  const rejected = useRejected();
  return useMemo(() => {
    const rows = undecidedIn(view.rows, rejected);
    const [first] = batchLists(view, view.rows, rows, findRenames(view.rows)).stories;
    return { rows, href: first === undefined ? null : storyPath(view.batch.id, first.story, showQuery("undecided")) };
  }, [view, rejected]);
}

export function ReviewUndecided({ undecided: { rows, href } }: { undecided: Undecided }) {
  if (href === null) return null;
  return (
    <AppLinkButton variant="primary" href={href}>
      Review {plural(rows.length, "undecided image")}
    </AppLinkButton>
  );
}
