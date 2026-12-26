// Signing in through GitHub, by pgstencil's Better Auth adapter, for one writer. The Worker drives the
// adapter from the server, so the sign-in page needs no script, and only GitHub's callback reaches the
// adapter from outside. See docs/specs/access.md -> Who can do what.

import { errorId, logError } from "../server/http.ts";
import { passes } from "./passes.ts";
import { sentOnPage } from "./sign-in-page.ts";

/** What a request to the auth adapter gets back. */
export type AuthFetch = (request: Request) => Promise<Response>;

export interface Login {
  /** Starts signing in: GitHub's authorization page, with the cookies the adapter set to finish it. */
  begin(request: Request, next: string): Promise<Response>;
  /** GitHub's redirect back, which the adapter turns into a session cookie. */
  callback(request: Request): Promise<Response>;
  /** Where the adapter sends a browser after signing in: on to `next` for the writer, and anyone else signed out, with a page that sends them on to the mailing list. */
  landed(request: Request): Promise<Response>;
  /** Ends this browser's session. */
  signOut(request: Request): Promise<Response>;
  /** The writer, if this request's cookie is their session, or else nobody. */
  writerOf(request: Request): Promise<string | null>;
  /**
   * Whether this request's session may view a private project, which for now only the writer's may. Unlike `writerOf`,
   * its answer lasts up to `VIEW_MS`, in a cookie to set, so that a page's hundreds of images don't each ask the adapter.
   */
  mayView(request: Request): Promise<{ readonly may: boolean; readonly setCookie: string | null }>;
}

export interface LoginConfig {
  /** `APP_ORIGIN`, which the adapter holds every write to. */
  readonly origin: string;
  readonly auth: AuthFetch;
  /** The one GitHub account that can sign in, by its numeric user ID, since a login can be renamed and reused. */
  readonly writerGithubId: string;
  /** What decisions record as their decider. */
  readonly writerName: string;
  /** Where anyone else goes after signing in: selfie.dev's beta ask, at `#join=<email>`. */
  readonly signupUrl: string;
  /** What signs the cookie that says a session may view. */
  readonly secret: string;
  readonly now?: () => number;
}

/** How long a session that could view a private project goes without being asked about again. */
export const VIEW_MS = 5 * 60 * 1000;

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

export function pgstencilLogin({ origin, auth, writerGithubId, writerName, signupUrl, secret, now = Date.now }: LoginConfig): Login {
  const https = origin.startsWith("https:");
  const nextCookie = https ? "__Host-selfie-next" : "selfie-next";
  const viewCookie = https ? "__Host-selfie-view" : "selfie-view";
  const secure = https ? "; Secure" : "";
  const views = passes(secret, "view");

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

  /** The session's verified email, or nothing for an account GitHub gave none, or a session that's gone. */
  async function emailOf(request: Request): Promise<string | null> {
    const response = await auth(new Request(`${origin}/api/auth/get-session`, { headers: forwarded(request) }));
    if (!response.ok) return null;
    const session = (await response.json()) as { user?: { email?: unknown; emailVerified?: unknown } } | null;
    const email = session?.user?.email;
    return session?.user?.emailVerified === true && typeof email === "string" ? email : null;
  }

  async function writerOf(request: Request): Promise<string | null> {
    // Most people looking have no session, and asking the adapter costs a database connection.
    if (!hasSession(request)) return null;
    const response = await auth(new Request(`${origin}/api/auth/list-accounts`, { headers: forwarded(request) }));
    if (response.status === 401) return null;
    if (!response.ok) throw new Error(`The adapter's account list answered ${response.status}`);
    const accounts = (await response.json()) as readonly { providerId?: unknown; accountId?: unknown }[];
    return accounts.some(({ providerId, accountId }) => providerId === "github" && String(accountId) === writerGithubId) ? writerName : null;
  }

  async function mayView(request: Request) {
    const session = sessionOf(request);
    if (session === null) return { may: false, setCookie: null };
    // For this very session, so it's no use once a sign-out has taken the session's own cookie.
    const pass = cookieValues(request.headers.get("cookie")).get(viewCookie);
    if (pass !== undefined && (await views.check(pass, session, now())) === "good") return { may: true, setCookie: null };
    if ((await writerOf(request)) === null) return { may: false, setCookie: null };
    const issued = await views.issue(session, now() + VIEW_MS);
    return { may: true, setCookie: `${viewCookie}=${issued}; Path=/; Max-Age=${VIEW_MS / 1000}; HttpOnly; SameSite=Lax${secure}` };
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

    async landed(request) {
      const next = localPath(decoded(cookieValues(request.headers.get("cookie")).get(nextCookie) ?? "/"), origin);
      const forget = `${nextCookie}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
      if ((await writerOf(request)) !== null) return redirect(next, [], [forget]);
      // Someone else's GitHub account: their session goes at once, so for now only the writer is ever signed in,
      // and they're offered the beta instead. Their email rides in the fragment, which no server sees.
      // A page sends them there, since a redirect off this site would be one more hop of the chain the sign-in
      // form started, and Chromium holds every hop of it to that page's `form-action`.
      const email = hasSession(request) ? await emailOf(request) : null;
      const headers = carrying({ "content-type": "text/html; charset=UTF-8" }, await signOutCookies(request), [forget]);
      return new Response(String(sentOnPage(`${signupUrl}#join=${encodeURIComponent(email ?? "")}`)), { headers });
    },

    async signOut(request) {
      return redirect("/", await signOutCookies(request));
    },

    writerOf,
    mayView,
  };
}
