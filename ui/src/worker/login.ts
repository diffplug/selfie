// Signing in through GitHub, by pgstencil's Better Auth adapter, which grants nothing by itself. The Worker drives the
// adapter from the server, so the sign-in page needs no script, and only GitHub's callback reaches the
// adapter from outside. See docs/specs/access.md -> Who can do what.

import { errorId, logError } from "../server/http.ts";
import type { Held } from "./held.ts";
import { passes } from "./passes.ts";

/** What a request to the auth adapter gets back. */
export type AuthFetch = (request: Request) => Promise<Response>;

export interface Login {
  /** Starts signing in: GitHub's authorization page, with the cookies the adapter set to finish it. */
  begin(request: Request, next: string): Promise<Response>;
  /** GitHub's redirect back, which the adapter turns into a session cookie. */
  callback(request: Request): Promise<Response>;
  /** Where the adapter sends a browser after signing in: on to `next`. */
  landed(request: Request): Response;
  /** Ends this browser's session. */
  signOut(request: Request): Promise<Response>;
  /** Whether this request has a session cookie at all, good or not. */
  hasSession(request: Request): boolean;
  /** The numeric ID of the GitHub account whose session this request's cookie is, or null if it's nobody's. */
  accountOf(request: Request): Promise<string | null>;
  /**
   * Whether this request's session may view a project, as `allowed` says of its account. Its yes lasts as long as that
   * answer does, in a cookie to set, so that a page's hundreds of images don't each ask the adapter. With no project,
   * the adapter is asked all the same.
   */
  mayView(request: Request, project: { readonly id: string; allowed(accountId: string): Promise<Held<boolean> | null> } | null): Promise<{ readonly may: boolean; readonly setCookie: string | null }>;
}

export interface LoginConfig {
  /** `APP_ORIGIN`, which the adapter holds every write to. */
  readonly origin: string;
  readonly auth: AuthFetch;
  /** What signs the cookie that says a session may view. */
  readonly secret: string;
  readonly now?: () => number;
}

export const SUCCESS_PATH = "/signed-in";
export const ERROR_PATH = "/sign-in?failed=1";

/**
 * Only somewhere on this site, so a link can't send someone off it after signing in. Resolved as the browser
 * that gets it will, which drops a tab or a newline and reads a backslash as a slash, and written as it resolved.
 */
export function localPath(next: unknown, origin: string): string {
  const url = typeof next === "string" ? URL.parse(next, origin) : null;
  // A path that starts with two slashes is another site's address once it's in a `Location`.
  return url?.origin === origin && !url.pathname.startsWith("//") ? `${url.pathname}${url.search}${url.hash}` : "/";
}

/** Every cookie sent, in order, one sent twice included. */
function cookiePairs(header: string | null): [name: string, value: string][] {
  return (header ?? "").split(";").flatMap((part) => {
    const at = part.indexOf("=");
    return at > 0 ? [[part.slice(0, at).trim(), part.slice(at + 1).trim()] as [string, string]] : [];
  });
}

const cookieValues = (header: string | null) => new Map(cookiePairs(header));

/** Only what the adapter reads: the browser's cookies, and the address its rate limits count. */
function forwarded(request: Request, extraCookies: readonly string[] = []): Headers {
  const headers = new Headers();
  const cookies = [request.headers.get("cookie"), ...extraCookies].filter((cookie): cookie is string => !!cookie);
  if (cookies.length > 0) headers.set("cookie", cookies.join("; "));
  const ip = request.headers.get("cf-connecting-ip");
  if (ip !== null) headers.set("cf-connecting-ip", ip);
  return headers;
}

/** The headers of an answer nothing keeps, carrying every cookie `from` set. */
function carrying(headers: Record<string, string>, from: readonly Response[], extra: readonly string[] = []): Headers {
  const all = new Headers({ ...headers, "cache-control": "no-store" });
  for (const response of from) for (const line of response.headers.getSetCookie()) all.append("set-cookie", line);
  for (const line of extra) all.append("set-cookie", line);
  return all;
}

const redirect = (location: string, from: readonly Response[], extra?: readonly string[]) => new Response(null, { status: 303, headers: carrying({ location }, from, extra) });

/** A cookie's value as it was set, or nothing if someone set one that doesn't decode. */
const decoded = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

/** Every session cookie of this request, as one text, or nothing if it has none. All of them, since which of two with one name counts is up to the adapter. */
const sessionOf = (request: Request): string | null => {
  const held = cookiePairs(request.headers.get("cookie")).filter(([name]) => name.endsWith(".session_token"));
  return held.length === 0 ? null : JSON.stringify(held);
};

const hasSession = (request: Request) => sessionOf(request) !== null;

export function pgstencilLogin({ origin, auth, secret, now = Date.now }: LoginConfig): Login {
  const https = origin.startsWith("https:");
  const nextCookie = https ? "__Host-selfie-next" : "selfie-next";
  /** One for each project, since what one lets someone see says nothing of another. */
  const viewCookie = (project: string) => `${https ? "__Host-" : ""}selfie-view-${project}`;
  const secure = https ? "; Secure" : "";
  const views = passes(secret, "view");
  const viewSubject = (session: string, project: string) => JSON.stringify([session, project]);

  /** A write the adapter takes: from this origin, with its CSRF token, as JSON. Both answers set cookies the browser keeps. */
  async function write(request: Request, path: string, body: unknown): Promise<[csrf: Response, response: Response]> {
    const csrf = await auth(new Request(`${origin}/api/auth/csrf`, { headers: forwarded(request) }));
    if (!csrf.ok) throw new Error(`The adapter's CSRF token answered ${csrf.status}`);
    const { csrf: token } = (await csrf.json()) as { csrf: string };
    // With the `name=value` of each cookie the CSRF answer sets.
    const headers = forwarded(request, csrf.headers.getSetCookie().map((line) => line.split(";")[0]!.trim()));
    headers.set("origin", origin);
    headers.set("x-csrf-token", token);
    headers.set("content-type", "application/json");
    const response = await auth(new Request(`${origin}/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
    if (!response.ok) throw new Error(`The adapter's ${path} answered ${response.status}`);
    return [csrf, response];
  }

  /** What ends this browser's session, if it has one. */
  const signOutCookies = async (request: Request): Promise<Response[]> => (hasSession(request) ? write(request, "/sign-out", {}) : []);

  async function accountOf(request: Request): Promise<string | null> {
    // Most people looking have no session, and asking the adapter costs a database connection.
    if (!hasSession(request)) return null;
    const response = await auth(new Request(`${origin}/api/auth/list-accounts`, { headers: forwarded(request) }));
    if (response.status === 401) return null;
    if (!response.ok) throw new Error(`The adapter's account list answered ${response.status}`);
    const accounts = (await response.json()) as readonly { providerId?: unknown; accountId?: unknown }[];
    const account = accounts.find(({ providerId }) => providerId === "github");
    return account === undefined ? null : String(account.accountId);
  }

  async function mayView(request: Request, project: Parameters<Login["mayView"]>[1]) {
    const session = sessionOf(request);
    if (session === null) return { may: false, setCookie: null };
    // For this very session, so it's no use once a sign-out has taken the session's own cookie.
    const pass = project === null ? undefined : cookieValues(request.headers.get("cookie")).get(viewCookie(project.id));
    if (project !== null && pass !== undefined && (await views.check(pass, viewSubject(session, project.id), now())) === "good") return { may: true, setCookie: null };
    const account = await accountOf(request);
    const allowed = account === null || project === null ? null : await project.allowed(account);
    if (project === null || !allowed?.value) return { may: false, setCookie: null };
    // No longer than GitHub's answer holds, so the two together never let anyone look for longer than either.
    const issued = await views.issue(viewSubject(session, project.id), allowed.until);
    const seconds = Math.max(0, Math.floor((allowed.until - now()) / 1000));
    return { may: true, setCookie: `${viewCookie(project.id)}=${issued}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure}` };
  }

  return {
    async begin(request, next) {
      const [csrf, response] = await write(request, "/sign-in/social", { provider: "github" });
      const { url } = (await response.json()) as { url: string };
      if (new URL(url).origin !== "https://github.com") throw new Error("The adapter sent sign-in somewhere other than GitHub");
      return redirect(url, [csrf, response], [`${nextCookie}=${encodeURIComponent(localPath(next, origin))}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax${secure}`]);
    },

    async callback(request) {
      const response = await auth(new Request(request.url, { headers: forwarded(request) }));
      const location = response.headers.get("location");
      const to = location === null ? null : new URL(location, origin);
      if (to !== null && to.origin === origin && to.pathname === SUCCESS_PATH) return response;
      // GitHub or the adapter refused: logged under a code the sign-in page shows, with whatever the adapter said.
      const id = errorId();
      const said = to === null ? (await response.text()).slice(0, 500) : `to ${to.pathname}${to.search}`;
      logError(id, `GitHub's sign-in callback answered ${response.status}, ${said}`);
      return redirect(`/sign-in?failed=${id}`, [response]);
    },

    landed(request) {
      const next = localPath(decoded(cookieValues(request.headers.get("cookie")).get(nextCookie) ?? "/"), origin);
      return redirect(next, [], [`${nextCookie}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`]);
    },

    async signOut(request) {
      return redirect("/", await signOutCookies(request));
    },

    hasSession,
    accountOf,
    mayView,
  };
}
