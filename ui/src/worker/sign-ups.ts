// Who may add a repository, and adding one, in the Postgres that signing in uses. Its role there can record that someone
// asked, but not invite them, and add a project, but not change one. See docs/specs/cloud.md -> Adding a project.
import { queryDatabase } from "pgstencil/postgres";
import type { Addable } from "./github.ts";

export interface SignUps {
  /** Whether the operator has invited the GitHub account with this numeric ID, or it has only asked. */
  standingOf(accountId: string): Promise<"invited" | "asked" | "stranger">;
  /** Records that they'd like to be invited, once. */
  ask(accountId: string): Promise<void>;
  /** Adds a project to the registry, unless one with its ID or its name is there. */
  add(repository: Addable, accountId: string): Promise<void>;
}

export function signUps(url: string): SignUps {
  /** With only Postgres's own code for what went wrong, since its message can quote the row, and every error is logged. */
  const query = async <T extends object>(text: string, values: unknown[]): Promise<T[]> => {
    try {
      return await queryDatabase<T>(url, text, values);
    } catch (error) {
      const { code } = (error ?? {}) as { code?: unknown };
      throw new Error(`Postgres couldn't be asked about signing up: ${typeof code === "string" && /^\w{1,20}$/.test(code) ? code : "unknown"}`);
    }
  };
  return {
    async standingOf(accountId) {
      const [row] = await query<{ invited: boolean }>("SELECT invited_at IS NOT NULL AS invited FROM invitations WHERE account_id = $1", [accountId]);
      return row === undefined ? "stranger" : row.invited ? "invited" : "asked";
    },
    async ask(accountId) {
      await query("INSERT INTO invitations (account_id) VALUES ($1) ON CONFLICT DO NOTHING", [accountId]);
    },
    async add({ id, owner, name, defaultBranch, isPrivate }, accountId) {
      await query("INSERT INTO projects (id, owner, name, default_branch, listed_private, added_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING", [id, owner, name, defaultBranch, isPrivate, accountId]);
    },
  };
}
