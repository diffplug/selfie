// The GitHub App, as far as the service needs it: which commits a repository has, saying what a
// commit's snapshots read as, and which pull requests are open. See docs/specs/access.md -> GitHub App.
import { sign } from "hono/jwt";
import type { OpenPullRequest } from "../shared/api.ts";
import type { CommitStatus } from "../shared/commit-status.ts";

export interface Repository {
  /** Its numeric ID, which a rename keeps and no other repository can have. */
  readonly id: string;
  readonly owner: string;
  readonly name: string;
}

/** What GitHub lets one account do with a repository. */
export interface PersonAccess {
  /** What the account is called now, though it's asked about by its ID. */
  readonly login: string;
  /** It can read the repository, and not only because everyone can. */
  readonly view: boolean;
  /** It can push to the repository, which is what approving takes. */
  readonly decide: boolean;
}

/** What the Worker needs from GitHub, which a test stands in for. */
export interface GitHub {
  /** Whether anyone at all may see it. Throws if GitHub won't say. */
  isPublic(repository: Repository): Promise<boolean>;
  /** What the account with this numeric ID may do, or null if there's no such account. Throws if GitHub won't say. */
  accessOf(repository: Repository, accountId: string): Promise<PersonAccess | null>;
  hasCommit(repository: Repository, sha: string): Promise<boolean>;
  postStatus(repository: Repository, sha: string, status: CommitStatus, targetUrl: string): Promise<void>;
  /** The newest updated first, up to `MAX_PULL_REQUESTS`. */
  openPullRequests(repository: Repository): Promise<readonly OpenPullRequest[]>;
}

/** As many as a list to look down is any use for, since each is a status worked out on every look. */
export const MAX_PULL_REQUESTS = 30;
/** A page waits on this, so GitHub being slow mustn't make it hang. */
const PAGE_TIMEOUT_MS = 5000;
/** Less, since everyone refused is made to wait longer than these take (`REFUSAL_MS` in `app.ts`), and an answer held from before is used only once these run out. */
const VISIBILITY_TIMEOUT_MS = 1500;
const PERSON_TIMEOUT_MS = 2500;

/** What `GET /repos/{owner}/{repo}/pulls` answers, as far as this reads it. `head.repo` is null once a fork is deleted. */
interface GitHubPull {
  readonly number: number;
  readonly title: string;
  readonly html_url: string;
  readonly draft: boolean;
  readonly head: { readonly ref: string; readonly sha: string; readonly repo: { readonly full_name: string } | null };
}

// They last an hour, so there's room for a request that started just before this ran out.
const TOKEN_KEPT_MS = 50 * 60 * 1000;

/**
 * Its result, or an error that says only what kind it was. The runtime's own can quote the address asked for, or what
 * was answered, either of which can name a private repository, and every error is logged.
 */
async function quietly<T>(what: string, work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw new Error(`${what}: ${error instanceof Error ? error.name : "unknown"}`);
  }
}

const jsonOf = <T>(response: Response) => quietly("GitHub's answer couldn't be read", response.json() as Promise<T>);

export function githubApp({ appId, privateKey }: { readonly appId: string; readonly privateKey: string }): GitHub {
  const ask = (path: string, token: string, init: RequestInit = {}) =>
    quietly(
      "GitHub couldn't be asked",
      fetch(`https://api.github.com${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "selfie", "x-github-api-version": "2022-11-28" },
      }),
    );

  // No error names a repository but by its ID, since each is logged, and a private one's name is private.
  // So that a status needn't sign anything twice in the hour. By ID, as each token is for one repository, whatever it's called.
  const tokens = new Map<string, { readonly token: string; readonly until: number }>();
  const tokenFor = async ({ id: repositoryId, owner, name }: Repository, signal: AbortSignal | null): Promise<string> => {
    const held = tokens.get(repositoryId);
    if (held !== undefined && held.until > Date.now()) return held.token;
    const now = Math.floor(Date.now() / 1000);
    // A little in the past, since GitHub's clock may be behind this one.
    const jwt = await sign({ iat: now - 30, exp: now + 300, iss: appId }, privateKey, "RS256");
    const installation = await ask(`/repos/${owner}/${name}/installation`, jwt, { signal });
    if (!installation.ok) throw new Error(`The GitHub App isn't installed on ${repositoryId}: ${installation.status}`);
    const { id } = await jsonOf<{ id: number }>(installation);
    // For that one repository, by its ID, so if another has since taken the name, this can neither read it nor write to it.
    const created = await ask(`/app/installations/${id}/access_tokens`, jwt, { method: "POST", body: JSON.stringify({ repository_ids: [Number(repositoryId)] }), signal });
    if (!created.ok) throw new Error(`GitHub wouldn't give a token for ${repositoryId}: ${created.status}`);
    const { token } = await jsonOf<{ token: string }>(created);
    tokens.set(repositoryId, { token, until: Date.now() + TOKEN_KEPT_MS });
    return token;
  };
  /** Asks as a repository's installation, once more with a new token if GitHub won't take the one kept. */
  const askAs = async (repository: Repository, path: string, init: RequestInit = {}) => {
    const signal = init.signal ?? null;
    const answer = await ask(path, await tokenFor(repository, signal), init);
    if (answer.status !== 401) return answer;
    // GitHub stops taking a token well before its hour is up when the App is reinstalled, or the token revoked.
    tokens.delete(repository.id);
    return ask(path, await tokenFor(repository, signal), init);
  };
  const askAbout = (repository: Repository, path: string, init?: RequestInit) => askAs(repository, `/repos/${repository.owner}/${repository.name}${path}`, init);
  /** Whether it's private, or null if GitHub's answer doesn't say so of this very one. */
  const isPrivate = async (repository: Repository, signal: AbortSignal): Promise<boolean | null> => {
    const response = await askAbout(repository, "", { signal });
    if (!response.ok) throw new Error(`GitHub wouldn't say whether ${repository.id} is public: ${response.status}`);
    const said = await jsonOf<{ id?: unknown; private?: unknown }>(response);
    // Another repository that has since taken the name says nothing of this one.
    return String(said.id) === repository.id && typeof said.private === "boolean" ? said.private : null;
  };

  return {
    async isPublic(repository) {
      return (await isPrivate(repository, AbortSignal.timeout(VISIBILITY_TIMEOUT_MS))) === false;
    },
    async accessOf(repository, accountId) {
      // One bound for all of it. No error says whose account it was, since each is logged.
      const signal = AbortSignal.timeout(PERSON_TIMEOUT_MS);
      if (!/^\d+$/.test(accountId)) throw new Error("An account's ID isn't a number");
      const account = await askAs(repository, `/user/${accountId}`, { signal });
      if (account.status === 404) return null;
      if (!account.ok) throw new Error(`GitHub wouldn't say what an account is called: ${account.status}`);
      const { login } = await jsonOf<{ login?: unknown }>(account);
      if (typeof login !== "string" || login === "") throw new Error("GitHub didn't say what an account is called");
      const response = await askAbout(repository, `/collaborators/${encodeURIComponent(login)}/permission`, { signal });
      if (response.status === 404) return { login, view: false, decide: false };
      if (!response.ok) throw new Error(`GitHub wouldn't say what an account may do in ${repository.id}: ${response.status}`);
      const { permission, user } = await jsonOf<{ permission?: unknown; user?: { id?: unknown } | null }>(response);
      // It's asked for by login, which someone else may have taken since a moment ago.
      if (String(user?.id) !== accountId) return { login, view: false, decide: false };
      // `maintain` is said as `write`, and `triage` as `read`.
      if (permission === "admin" || permission === "write") return { login, view: true, decide: true };
      // GitHub says `read` of everyone there is if the repository is public, even one listed here as private.
      return { login, view: permission === "read" && (await isPrivate(repository, signal)) === true, decide: false };
    },
    async hasCommit(repository, sha) {
      const response = await askAbout(repository, `/commits/${sha}`);
      if (response.ok) return true;
      // GitHub answers 422 for a full SHA it doesn't have, and 404 for a repository's missing commit.
      if (response.status === 404 || response.status === 422) return false;
      throw new Error(`GitHub couldn't say whether it has ${sha}: ${response.status}`);
    },
    async postStatus(repository, sha, { state, description }, targetUrl) {
      const response = await askAbout(repository, `/statuses/${sha}`, {
        method: "POST",
        // One context per commit, so a new status replaces the last.
        body: JSON.stringify({ state, description: description.slice(0, 140), context: "selfie", target_url: targetUrl }),
      });
      if (!response.ok) throw new Error(`GitHub wouldn't take a status for ${sha}: ${response.status}`);
    },
    async openPullRequests(repository) {
      const { owner, name } = repository;
      // One bound for all of it, since a token may need asking for first.
      const signal = AbortSignal.timeout(PAGE_TIMEOUT_MS);
      const response = await askAbout(repository, `/pulls?state=open&sort=updated&direction=desc&per_page=${MAX_PULL_REQUESTS}`, { signal });
      if (!response.ok) throw new Error(`GitHub wouldn't list ${repository.id}'s pull requests: ${response.status}`);
      const own = `${owner}/${name}`.toLowerCase();
      return (await jsonOf<readonly GitHubPull[]>(response)).map(({ number, title, html_url, draft, head }) => ({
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
