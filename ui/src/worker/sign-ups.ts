// Who may add a repository, and adding one, in the Postgres that signing in uses. Its role there can record that someone
// asked, but not invite them, and add a project, but change nothing of one but its name. See docs/specs/cloud.md -> Adding a project.
import type { Addable, Repository } from "./github.ts";
import { quietQuery } from "./quiet-query.ts";

export interface SignUps {
  /** Whether the operator has invited the GitHub account with this numeric ID, or it has only asked. */
  standingOf(accountId: string): Promise<"invited" | "asked" | "stranger">;
  /** Records that they'd like to be invited, once. */
  ask(accountId: string): Promise<void>;
  /** Adds a project to the registry, unless one with its ID is there. */
  add(repository: Addable, accountId: string): Promise<void>;
  /** Says what a project's repository is called now, keeping what it was called before. */
  rename(repository: Repository): Promise<void>;
  /** Deletes all that's kept of an account, its sessions and invitation included, and none of the projects it added. */
  forget(accountId: string): Promise<void>;
}

export function signUps(url: string): SignUps {
  const query = quietQuery(url, "signing up");
  return {
    async standingOf(accountId) {
      const [row] = await query<{ invited: boolean }>("SELECT invited_at IS NOT NULL AS invited FROM invitations WHERE account_id = $1", [accountId]);
      return row === undefined ? "stranger" : row.invited ? "invited" : "asked";
    },
    async ask(accountId) {
      await query("INSERT INTO invitations (account_id) VALUES ($1) ON CONFLICT DO NOTHING", [accountId]);
    },
    async add({ id, owner, name, defaultBranch, isPrivate }, accountId) {
      await query("INSERT INTO projects (id, owner, name, default_branch, listed_private, added_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING", [id, owner, name, defaultBranch, isPrivate, accountId]);
    },
    async rename({ id, owner, name }) {
      await query("SELECT rename_project($1, $2, $3)", [id, owner, name]);
    },
    async forget(accountId) {
      await query("SELECT forget_account($1)", [accountId]);
    },
  };
}
