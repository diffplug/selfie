// The GitHub App, as far as the service needs it: which commits a repository has, saying what a
// commit's snapshots read as, and which pull requests are open. See docs/specs/access.md -> GitHub App.
import { sign } from "hono/jwt";
import type { OpenPullRequest } from "../shared/api.ts";
import type { CommitStatus } from "../shared/commit-status.ts";

export interface Repository {
  readonly owner: string;
  readonly name: string;
}

/** What the Worker needs from GitHub, which a test stands in for. */
export interface GitHub {
  hasCommit(repository: Repository, sha: string): Promise<boolean>;
  postStatus(repository: Repository, sha: string, status: CommitStatus, targetUrl: string): Promise<void>;
  /** The newest updated first, up to `MAX_PULL_REQUESTS`. */
  openPullRequests(repository: Repository): Promise<readonly OpenPullRequest[]>;
}

/** As many as a list to look down is any use for, since each is a status worked out on every look. */
export const MAX_PULL_REQUESTS = 30;
/** A page waits on this, so GitHub being slow mustn't make it hang. */
const PULL_REQUESTS_TIMEOUT_MS = 5000;

/** What `GET /repos/{owner}/{repo}/pulls` answers, as far as this reads it. `head.repo` is null once a fork is deleted. */
interface GitHubPull {
  readonly number: number;
  readonly title: string;
  readonly html_url: string;
  readonly draft: boolean;
  readonly head: { readonly ref: string; readonly sha: string; readonly repo: { readonly full_name: string } | null };
}

const API = "https://api.github.com";
/** One context per commit, so a new status replaces the last. */
const STATUS_CONTEXT = "selfie";
// They last an hour, so there's room for a request that started just before this ran out.
const TOKEN_KEPT_MS = 50 * 60 * 1000;

export function githubApp({ appId, privateKey }: { readonly appId: string; readonly privateKey: string }): GitHub {
  const ask = (path: string, token: string, init: RequestInit = {}) =>
    fetch(`${API}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "selfie", "x-github-api-version": "2022-11-28" },
    });

  // So that a status needn't sign anything twice in the hour.
  const tokens = new Map<string, { readonly token: string; readonly until: number }>();
  const tokenFor = async ({ owner, name }: Repository, signal?: AbortSignal): Promise<string> => {
    const key = `${owner}/${name}`;
    const held = tokens.get(key);
    if (held !== undefined && held.until > Date.now()) return held.token;
    const now = Math.floor(Date.now() / 1000);
    // A little in the past, since GitHub's clock may be behind this one.
    const jwt = await sign({ iat: now - 30, exp: now + 300, iss: appId }, privateKey, "RS256");
    const installation = await ask(`/repos/${owner}/${name}/installation`, jwt, { signal: signal ?? null });
    if (!installation.ok) throw new Error(`The GitHub App isn't installed on ${key}: ${installation.status}`);
    const { id } = (await installation.json()) as { id: number };
    const created = await ask(`/app/installations/${id}/access_tokens`, jwt, { method: "POST", signal: signal ?? null });
    if (!created.ok) throw new Error(`GitHub wouldn't give a token for ${key}: ${created.status}`);
    const { token } = (await created.json()) as { token: string };
    tokens.set(key, { token, until: Date.now() + TOKEN_KEPT_MS });
    return token;
  };

  return {
    async hasCommit(repository, sha) {
      const response = await ask(`/repos/${repository.owner}/${repository.name}/commits/${sha}`, await tokenFor(repository));
      if (response.ok) return true;
      // GitHub answers 422 for a full SHA it doesn't have, and 404 for a repository's missing commit.
      if (response.status === 404 || response.status === 422) return false;
      throw new Error(`GitHub couldn't say whether it has ${sha}: ${response.status}`);
    },
    async postStatus(repository, sha, { state, description }, targetUrl) {
      const response = await ask(`/repos/${repository.owner}/${repository.name}/statuses/${sha}`, await tokenFor(repository), {
        method: "POST",
        body: JSON.stringify({ state, description: description.slice(0, 140), context: STATUS_CONTEXT, target_url: targetUrl }),
      });
      if (!response.ok) throw new Error(`GitHub wouldn't take a status for ${sha}: ${response.status}`);
    },
    async openPullRequests(repository) {
      const { owner, name } = repository;
      // One bound for all of it, since a token may need asking for first.
      const signal = AbortSignal.timeout(PULL_REQUESTS_TIMEOUT_MS);
      const response = await ask(`/repos/${owner}/${name}/pulls?state=open&sort=updated&direction=desc&per_page=${MAX_PULL_REQUESTS}`, await tokenFor(repository, signal), { signal });
      if (!response.ok) throw new Error(`GitHub wouldn't list ${owner}/${name}'s pull requests: ${response.status}`);
      const own = `${owner}/${name}`.toLowerCase();
      return ((await response.json()) as readonly GitHubPull[]).map(({ number, title, html_url, draft, head }) => ({
        number,
        title,
        url: html_url,
        branch: head.ref,
        headSha: head.sha,
        fromFork: head.repo?.full_name.toLowerCase() !== own,
        draft,
      }));
    },
  };
}
