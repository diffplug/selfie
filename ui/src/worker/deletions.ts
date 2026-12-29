// Deleting a project: asking for it, which hides it at once, and erasing everything it held 5 days later. See
// docs/specs/cloud.md -> Deleting a project.
import { eraseProject, type ErasableBucketLike } from "selfie-store/adapters/r2";
import { quietQuery } from "./quiet-query.ts";

/** How long after it's asked for a project is erased, until when the operator can bring it back. `006_deletions.sql` holds the registry's row to it too. */
export const ERASED_AFTER_DAYS = 5;
/** Cloudflare stops a scheduled run after 15 minutes. What's left goes in the next. */
const DEADLINE_MS = 13 * 60 * 1000;

export interface Deletions {
  /** Hides a project from the next time the registry is read, for the GitHub account with this numeric ID. */
  ask(project: string, accountId: string): Promise<void>;
  /** Whether it's been asked for, and isn't done yet. */
  isAsked(project: string): Promise<boolean>;
  /** Whether any is a day later than it should be. */
  isLate(): Promise<boolean>;
  /** Those to erase now. */
  due(): Promise<readonly string[]>;
  /** Takes one that's due out of the registry, and what says it was deleted. */
  forget(project: string): Promise<void>;
}

export function deletions(url: string): Deletions {
  const query = quietQuery(url, "deleting projects");
  return {
    async ask(project, accountId) {
      await query("INSERT INTO deletions (project, asked_by) VALUES ($1, $2) ON CONFLICT DO NOTHING", [project, accountId]);
    },
    isAsked: async (project) => (await query("SELECT 1 AS asked FROM deletions WHERE project = $1", [project])).length > 0,
    isLate: async () => (await query(`SELECT 1 AS late FROM deletions WHERE asked_at < now() - interval '${ERASED_AFTER_DAYS + 1} days' LIMIT 1`)).length > 0,
    due: async () => (await query<{ project: string }>(`SELECT project::text FROM deletions WHERE asked_at <= now() - interval '${ERASED_AFTER_DAYS} days' ORDER BY asked_at`)).map(({ project }) => project),
    async forget(project) {
      await query("SELECT forget_project($1)", [project]);
    },
  };
}

export interface Erasing extends Pick<Deletions, "due" | "forget"> {
  /** A project's own object, which can empty itself. */
  readonly object: (project: string) => { erase(): Promise<void> };
  readonly bucket: ErasableBucketLike;
  /** Whether a project is hosted by more than its row in the registry, and so is never erased for that row. */
  readonly isElsewhere: (project: string) => boolean;
  readonly now?: () => number;
}

/** Erases every project that's due, or as much as there's time for. Its row goes last, so one that stops halfway is due again. */
export async function eraseDue({ due, forget, object, bucket, isElsewhere, now = Date.now }: Erasing): Promise<void> {
  const until = now() + DEADLINE_MS;
  const inTime = () => now() < until;
  for (const project of await due()) {
    if (!inTime()) return;
    try {
      if (isElsewhere(project)) throw new Error("It's written down with the Worker too");
      await object(project).erase();
      if (!(await eraseProject(bucket, project, inTime))) return;
      await forget(project);
      // By its ID, which isn't private, as every line about a project is.
      console.log(`Project ${project} is erased.`);
    } catch (error) {
      console.error(`Project ${project} wasn't erased: ${error instanceof Error ? error.message : "unknown"}`);
    }
  }
}
