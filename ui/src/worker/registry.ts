// The projects hosted that aren't written down in `projects.ts` or its secret: rows in the Postgres that signing in
// uses. See docs/specs/cloud.md -> The registry.
import { queryDatabase } from "pgstencil/postgres";
import type { Limits } from "./limits.ts";
import type { HostedListing } from "./projects.ts";

/** How long the list is used before it's read again, and how long it's still used while Postgres can't say. */
const FRESH_MS = 60 * 1000;
const HELD_MS = 60 * 60 * 1000;
/** How long after Postgres couldn't say it's asked again, so that being down doesn't cost every request a wait. */
const REFUSED_MS = 5 * 1000;
const TIMEOUT_MS = 5 * 1000;

/** Which rows are hosted, and copied each night: all but those someone has asked to delete. */
export const HOSTED = "NOT EXISTS (SELECT 1 FROM deletions WHERE deletions.project = projects.id)";

export interface Registry {
  /**
   * Every project in it, read since `since`, a time in milliseconds, if one is given and Postgres can say. Throws if it
   * can't and there's no list from within the hour.
   */
  list(since?: number): Promise<readonly HostedListing[]>;
}

/** All of it at once, so what a request is for makes no difference to what's asked, or to how long that takes. */
export const loadProjects = (url: string): Promise<HostedListing[]> =>
  queryDatabase<{ id: string; owner: string; name: string; formerNames: string[]; defaultBranch: string; listedPrivate: boolean; addedAt: string; uploadsPaused: boolean; limits: Partial<Limits> }>(
    url,
    `SELECT id::text, owner, name, former_names AS "formerNames", default_branch AS "defaultBranch", listed_private AS "listedPrivate", added_at::text AS "addedAt", uploads_paused AS "uploadsPaused",
      json_strip_nulls(json_build_object('rendersPerMonth', renders_per_month, 'filesPerMonth', files_per_month, 'storedBytes', stored_bytes, 'fileBytes', file_bytes)) AS limits FROM projects WHERE ${HOSTED} ORDER BY named_at, id`,
  );

/** When the latest night's copies were done, and how many projects' weren't, or null if there's been no night. */
export const loadLastCopies = async (url: string): Promise<LastCopies | null> =>
  (await queryDatabase<{ finishedAt: Date; failed: number }>(url, `SELECT finished_at AS "finishedAt", failed FROM nightly_copies ORDER BY day DESC LIMIT 1`)).map(({ finishedAt, failed }) => ({ finishedAt: finishedAt.getTime(), failed }))[0] ?? null;

export interface LastCopies {
  readonly finishedAt: number;
  readonly failed: number;
}

export function registry(load: () => Promise<readonly HostedListing[]>, now: () => number = Date.now): Registry {
  // Only an answer is kept, and never the asking, since a request waiting on another's would wait forever if that one were canceled.
  let held: { readonly projects: readonly HostedListing[]; readonly asked: number } | null = null;
  let refused = -Infinity;
  /** What's held, if it's from the last `within`. */
  const heldWithin = (within: number) => (held !== null && now() - held.asked < within ? held.projects : null);

  return {
    async list(since = -Infinity) {
      const fresh = heldWithin(FRESH_MS);
      if (fresh !== null && held !== null && held.asked > since) return fresh;
      if (now() - refused >= REFUSED_MS) {
        const asked = now();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const late = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Postgres took too long")), TIMEOUT_MS);
          });
          const projects = await Promise.race([load(), late]);
          // Another request may have asked later and heard first.
          if (held === null || held.asked <= asked) held = { projects, asked };
          return held.projects;
        } catch (error) {
          refused = now();
          // Its message alone, since anything else on it could hold a row.
          console.error(`The registry of projects couldn't be read: ${error instanceof Error ? error.message : "unknown"}`);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      }
      const old = heldWithin(HELD_MS);
      if (old === null) throw new Error("The registry of projects can't be read, and nothing recent is held");
      return old;
    },
  };
}
