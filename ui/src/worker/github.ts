// The GitHub App, as far as the service needs it: which commits a repository has, saying what a
// commit's snapshots read as, and which pull requests are open. See docs/specs/access.md -> GitHub App.
import { sign } from "hono/jwt";
import type { OpenPullRequest } from "../shared/api.ts";
import type { CommitState } from "../shared/commit-status.ts";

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
  /** It administers the repository, which is what deleting its project takes. */
  readonly admin: boolean;
}

/** A repository as someone could add it. */
export interface Addable extends Repository {
  readonly defaultBranch: string;
  readonly isPrivate: boolean;
}

/** A commit's status as GitHub takes it, where `error` is one that says nothing checked the commit. */
export interface PostedStatus {
  readonly state: CommitState | "error";
  readonly description: string;
}

/** What the Worker needs from GitHub, which a test stands in for. */
export interface GitHub {
  /** Whether anyone at all may see it. Throws if GitHub won't say. */
  isPublic(repository: Repository): Promise<boolean>;
  /** What the account with this numeric ID may do, or null if there's no such account. Throws if GitHub won't say. */
  accessOf(repository: Repository, accountId: string): Promise<PersonAccess | null>;
  /**
   * Those the App is installed on that the account with this numeric ID has admin access to: the one with this name, or
   * those of an installation, the most recently pushed first, up to `MAX_ADDABLE`. None says nothing of why. Throws if GitHub won't say.
   */
  administered(where: { readonly owner: string; readonly name: string } | { readonly installation: string }, accountId: string): Promise<readonly Addable[]>;
  /**
   * What the repository with this numeric ID is called now, found through the App's installation where it may be, or null
   * if the App isn't installed on it there. Throws if GitHub won't say.
   */
  namedNow(mayBe: Repository): Promise<Repository | null>;
  hasCommit(repository: Repository, sha: string): Promise<boolean>;
  postStatus(repository: Repository, sha: string, status: PostedStatus, targetUrl: string): Promise<void>;
  /** The newest updated first, up to `MAX_PULL_REQUESTS`. */
  openPullRequests(repository: Repository): Promise<readonly OpenPullRequest[]>;
}

/** As many as a list to look down is any use for, since each is a status worked out on every look. */
export const MAX_PULL_REQUESTS = 30;
/** A page waits on this, so GitHub being slow mustn't make it hang. */
const PAGE_TIMEOUT_MS = 5000;
/** Less, since everyone refused is made to wait longer than these take (`REFUSAL_MS` in `app.ts`), and an answer held from before is used only once these run out. */
const VISIBILITY_TIMEOUT_MS = 2500;
const PERSON_TIMEOUT_MS = 2500;
/** Less too, leaving time to write down what it's called. */
const NAME_TIMEOUT_MS = 2000;
/** Less than the wait of someone refused with a session (`REFUSAL_MS` in `app.ts`), for all it takes to list what they could add. */
const ADDABLE_TIMEOUT_MS = 5500;
/** An installation can have thousands, and each is a question about whoever asked. */
const MAX_ADDABLE = 50;
const ASKED_AT_ONCE = 5;
/** GitHub lists them in an order of its own, so all are read to find the most recently pushed, 100 to a page, up to this many pages. */
const MAX_REPOSITORY_PAGES = 10;

/** A repository, as GitHub answers it, as far as adding one reads it. */
interface GitHubRepository {
  readonly id: number;
  readonly name: string;
  readonly owner: { readonly login: string };
  readonly default_branch: string;
  readonly private: boolean;
  readonly pushed_at: string | null;
}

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

  /** What asks as the App itself, and not as one installation of it. */
  const appToken = () => {
    const now = Math.floor(Date.now() / 1000);
    // A little in the past, since GitHub's clock may be behind this one.
    return sign({ iat: now - 30, exp: now + 300, iss: appId }, privateKey, "RS256");
  };

  /** The App's installation where a repository may be, or null if there's none there. Throws if GitHub won't say. */
  const installationAt = async ({ owner, name }: { readonly owner: string; readonly name: string }, jwt: string, signal: AbortSignal): Promise<string | null> => {
    const installed = await ask(`/repos/${owner}/${name}/installation`, jwt, { signal });
    if (installed.status === 404) return null;
    if (!installed.ok) throw new Error(`GitHub wouldn't say whether the App is installed: ${installed.status}`);
    return String((await jsonOf<{ id: number }>(installed)).id);
  };
  /**
   * A token that reads only the metadata of an installation's repositories, or of those given, which is never kept. Null
   * if there's no such installation, it's suspended, or it doesn't have them. Throws if GitHub won't say.
   */
  const readingToken = async (installation: string, only: { readonly repositories?: readonly string[]; readonly repository_ids?: readonly number[] }, jwt: string, signal: AbortSignal): Promise<string | null> => {
    const created = await ask(`/app/installations/${installation}/access_tokens`, jwt, { method: "POST", body: JSON.stringify({ permissions: { metadata: "read" }, ...only }), signal });
    if ([403, 404, 422].includes(created.status)) return null;
    if (!created.ok) throw new Error(`GitHub wouldn't give a token to list repositories with: ${created.status}`);
    return (await jsonOf<{ token: string }>(created)).token;
  };

  // No error names a repository but by its ID, since each is logged, and a private one's name is private.
  // So that a status needn't sign anything twice in the hour. By ID, as each token is for one repository, whatever it's called.
  const tokens = new Map<string, { readonly token: string; readonly until: number }>();
  const tokenFor = async ({ id: repositoryId, owner, name }: Repository, signal: AbortSignal | null): Promise<string> => {
    const held = tokens.get(repositoryId);
    if (held !== undefined && held.until > Date.now()) return held.token;
    const jwt = await appToken();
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
      const nothing = { login, view: false, decide: false, admin: false };
      if (response.status === 404) return nothing;
      if (!response.ok) throw new Error(`GitHub wouldn't say what an account may do in ${repository.id}: ${response.status}`);
      const { permission, user } = await jsonOf<{ permission?: unknown; user?: { id?: unknown } | null }>(response);
      // It's asked for by login, which someone else may have taken since a moment ago.
      if (String(user?.id) !== accountId) return nothing;
      // `maintain` is said as `write`, and `triage` as `read`.
      const writes = permission === "admin" || permission === "write";
      if (!writes && permission !== "read") return nothing;
      // Null if another repository has since taken the name, which is then the one they may do it in.
      const hidden = await isPrivate(repository, signal);
      if (writes) return { login, view: hidden !== null, decide: hidden !== null, admin: hidden !== null && permission === "admin" };
      // GitHub says `read` of everyone there is if the repository is public, even one listed here as private.
      return { ...nothing, view: hidden === true };
    },
    async administered(where, accountId) {
      const signal = AbortSignal.timeout(ADDABLE_TIMEOUT_MS);
      if (!/^\d+$/.test(accountId)) throw new Error("An account's ID isn't a number");
      const jwt = await appToken();
      let installation: string;
      if ("installation" in where) {
        if (!/^\d{1,15}$/.test(where.installation)) return [];
        installation = where.installation;
      } else {
        const installed = await installationAt(where, jwt, signal);
        if (installed === null) return [];
        installation = installed;
      }
      // Never kept, and good for nothing but this, since whoever asked may have named someone else's.
      const token = await readingToken(installation, "name" in where ? { repositories: [where.name] } : {}, jwt, signal);
      if (token === null) return [];
      const [account, listed] = await Promise.all([
        ask(`/user/${accountId}`, token, { signal }),
        ask("name" in where ? `/repos/${where.owner}/${where.name}` : "/installation/repositories?per_page=100&page=1", token, { signal }),
      ]);
      if (account.status === 404 || listed.status === 404) return [];
      if (!account.ok || !listed.ok) throw new Error(`GitHub wouldn't say who's asking, or what there is: ${account.status}, ${listed.status}`);
      const { login } = await jsonOf<{ login?: unknown }>(account);
      if (typeof login !== "string" || login === "") throw new Error("GitHub didn't say what an account is called");
      const said = await jsonOf<GitHubRepository | { readonly total_count: number; readonly repositories: readonly GitHubRepository[] }>(listed);
      const pages = "repositories" in said ? Math.min(Math.ceil(said.total_count / 100), MAX_REPOSITORY_PAGES) : 1;
      const others = await Promise.all(
        Array.from({ length: Math.max(0, pages - 1) }, async (_, index) => {
          const response = await ask(`/installation/repositories?per_page=100&page=${index + 2}`, token, { signal });
          if (!response.ok) throw new Error(`GitHub wouldn't list an installation's repositories: ${response.status}`);
          return (await jsonOf<{ readonly repositories: readonly GitHubRepository[] }>(response)).repositories;
        }),
      );
      const candidates = "repositories" in said ? [...said.repositories, ...others.flat()].sort((a, b) => (b.pushed_at ?? "").localeCompare(a.pushed_at ?? "")).slice(0, MAX_ADDABLE) : [said];
      const isAdmin = async ({ owner, name }: GitHubRepository) => {
        const response = await ask(`/repos/${owner.login}/${name}/collaborators/${encodeURIComponent(login)}/permission`, token, { signal });
        if (response.status === 404) return false;
        if (!response.ok) throw new Error(`GitHub wouldn't say whether an account administers a repository: ${response.status}`);
        const { permission, user } = await jsonOf<{ permission?: unknown; user?: { id?: unknown } | null }>(response);
        // It's asked for by login, which someone else may have taken since a moment ago.
        return permission === "admin" && String(user?.id) === accountId;
      };
      const administered: Addable[] = [];
      for (let at = 0; at < candidates.length; at += ASKED_AT_ONCE) {
        const some = candidates.slice(at, at + ASKED_AT_ONCE);
        const admin = await Promise.all(some.map(isAdmin));
        for (const [index, { id, owner, name, default_branch, private: isPrivate }] of some.entries())
          // Private unless GitHub says it isn't.
          if (admin[index]) administered.push({ id: String(id), owner: owner.login, name, defaultBranch: default_branch, isPrivate: isPrivate !== false });
      }
      return administered;
    },
    async namedNow({ id, owner, name }) {
      const signal = AbortSignal.timeout(NAME_TIMEOUT_MS);
      const jwt = await appToken();
      const installation = await installationAt({ owner, name }, jwt, signal);
      if (installation === null) return null;
      // For that one repository, so it's the only one the installation then lists, by whatever name.
      const token = await readingToken(installation, { repository_ids: [Number(id)] }, jwt, signal);
      if (token === null) return null;
      const listed = await ask("/installation/repositories", token, { signal });
      if (!listed.ok) throw new Error(`GitHub wouldn't say what ${id} is called: ${listed.status}`);
      const { repositories } = await jsonOf<{ readonly repositories: readonly GitHubRepository[] }>(listed);
      const found = repositories.find((repository) => String(repository.id) === id);
      return found === undefined ? null : { id, owner: found.owner.login, name: found.name };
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
