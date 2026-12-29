// What every API here answers the same way.
import type { Context, MiddlewareHandler } from "hono";
import { tryDecodeURIComponent } from "hono/utils/url";
import { imageMediaType } from "selfie-store";
import type { ApiError } from "../shared/api.ts";

/** Content-addressed, so a browser may keep it for good, and only that browser may. */
export const CONTENT_ADDRESSED = "private, max-age=31536000, immutable";

export const failure = (code: string, message: string): ApiError => ({ error: { code, message } });

/** An error a caller tells by its code, which the review routes answer with that code's status. */
export const coded = (code: string, message: string) => Object.assign(new Error(message), { code });

/**
 * A body of at most `most` bytes, or `tooLarge()` thrown, before reading it where its length says so, and
 * otherwise once it's sent more, since a sender may say nothing of its length.
 */
export async function boundedBody(context: Context, most: number, tooLarge: () => Error): Promise<Uint8Array> {
  if (Number(context.req.header("content-length") ?? 0) > most) throw tooLarge();
  const pieces: Uint8Array[] = [];
  let length = 0;
  for await (const piece of context.req.raw.body ?? []) {
    length += piece.length;
    // Leaving the loop cancels the rest of the body.
    if (length > most) throw tooLarge();
    pieces.push(piece);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const piece of pieces) {
    bytes.set(piece, at);
    at += piece.length;
  }
  return bytes;
}

/** What a body of at most `most` bytes, read as `boundedBody` reads it, says as JSON, or null if it isn't JSON. */
export async function boundedJson(context: Context, most: number, tooLarge: () => Error): Promise<unknown> {
  const text = new TextDecoder().decode(await boundedBody(context, most, tooLarge));
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export const INTERNAL_ERROR = failure("internal", "Something went wrong in the Selfie server. Its log says what.");

/** A new code for one error, which what a person sees and the log both carry, so one finds the other. */
export function errorId(): string {
  // Crockford's base 32, which has no I, L, O, or U to misread or mishear.
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[byte % 32]).join("");
}

/** Says what went wrong under its code, with the error behind it if there is one. */
export function logError(id: string, what: string, cause?: unknown): void {
  const causes: unknown[] = [];
  for (let at = cause; at !== undefined && causes.length < 4; at = at instanceof Error ? at.cause : undefined) causes.push(at);
  console.error(`Error ${id}: ${what}`, ...causes);
}

/** What the routes here call things. */
const ROUTE_WORDS = new Set(
  ("account api approved-since assets auth base batches built-storybooks callback captures commits context copies decisions delete deletions derived files finish github " +
    "health images kept limits missing needed new operator progress projects reached read renders repositories reviews rewind session sign-in sign-out " +
    "signed-in since-base status stories storybook storybooks unchanged").split(" "),
);
/** A count or a repository's ID, a commit, an image or build, or a batch. */
const ID = /^(\d+|[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const PASS = /^\d+-[0-9a-f]{64}$/i;

/**
 * A path as a log may keep it: only the routes' own words and IDs, and `…` for anything else, since it could be the
 * name of a private repository, a story, or a file, wherever in the path it is. So it has no pass in a link to a private
 * built Storybook either, which would still open it. Decoded as the routes decode it, and more than once, since
 * whatever is spelled with escapes says the same.
 */
export function loggedPath(pathname: string): string {
  let path = pathname;
  for (let times = 0; times < 5; times++) path = tryDecodeURIComponent(path);
  const parts = path.split("/").filter((part) => part !== "");
  const kept = parts.map((part) => (PASS.test(part) ? "<pass>" : ROUTE_WORDS.has(part) || ID.test(part) ? part : "…"));
  // A repository's owner and name may be words or numbers too, so where they'd be, neither is kept.
  const ofBuild = ID.test(parts[0] ?? "") && ["<pass>", "built-storybooks"].includes(kept[1] ?? "");
  const ours = ofBuild || (parts.length === 1 && ["account", "new"].includes(parts[0]!)) || ["api", "assets", "sign-in", "sign-out", "signed-in"].includes(parts[0] ?? "");
  const at = !ours ? 0 : parts[0] === "api" && parts[1] === "repositories" ? 2 : parts.length;
  if (at < parts.length) kept[at] = "<owner>";
  if (at + 1 < parts.length) kept[at + 1] = "<name>";
  return `/${kept.join("/")}`;
}

/**
 * Gives every error answer a code, and logs it under that code: a JSON error gets `error.id`, and a
 * plain text one a last line saying it. An error some handler caught is logged with it.
 */
export const errorCodes: MiddlewareHandler = async (context, next) => {
  await next();
  const response = context.res;
  if (response.status < 400) return;
  const type = response.headers.get("content-type") ?? "";
  const json = type.startsWith("application/json");
  if (!json && !type.startsWith("text/plain")) return;
  const text = await response.clone().text();
  let body: Partial<ApiError> | null = null;
  if (json) {
    try {
      body = JSON.parse(text) as Partial<ApiError>;
    } catch {
      return;
    }
    if (typeof body?.error !== "object" || body.error === null || "id" in body.error) return;
  }
  const id = errorId();
  const { pathname } = new URL(context.req.url);
  const said = body === null ? text : `${body.error!.code}: ${body.error!.message}`;
  logError(id, `${response.status} for ${context.req.method} ${loggedPath(pathname)}, ${said}`, response.status >= 500 ? context.error : undefined);
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const answer = body === null ? `${text}\nError code: ${id}` : JSON.stringify({ error: { ...body.error, id } });
  context.res = undefined;
  context.res = new Response(answer, { status: response.status, statusText: response.statusText, headers });
};

/** `nosniff` since a cloud store takes a file's body unread, so only this type says what it is. */
export function imageResponse(context: Context, bytes: Uint8Array) {
  return context.body(bytes as Uint8Array<ArrayBuffer>, 200, {
    "Content-Type": imageMediaType(bytes),
    "Cache-Control": CONTENT_ADDRESSED,
    "X-Content-Type-Options": "nosniff",
  });
}

/** Nothing an API says is cached, unless it says so itself. */
export const noStoreByDefault: MiddlewareHandler = async (context, next) => {
  await next();
  if (!context.res.headers.has("Cache-Control")) context.res.headers.set("Cache-Control", "no-store");
};

/** After answering where the platform can do that, so nobody waits on it, and otherwise before. */
export async function afterResponse(context: Context, work: Promise<void>): Promise<void> {
  let executionContext: Context["executionCtx"];
  try {
    executionContext = context.executionCtx;
  } catch {
    await work;
    return;
  }
  executionContext.waitUntil(work);
}
