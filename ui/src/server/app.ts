// The review routes over a `ReviewSource`, and the protections any deployment of them keeps. Nothing
// here is specific to a platform: Node's serving and the allowed hosts are in `local.ts`, and the
// Worker in `ui/src/worker/` brings its own of each, and its own login, without losing these.
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { checkImageFile, ImageDecodeError, isDerivedTag, isImageHash, type ImagePair } from "selfie-store";
import { boundedBody, boundedJson, coded, failure, imageResponse, INTERNAL_ERROR, noStoreByDefault } from "./http.ts";
import { MAX_CAPTURE_BYTES } from "../shared/addon.ts";
import { SYNC_LIMITS } from "../shared/sync-api.ts";
import { isKeptKey, MAX_DERIVED_PAIRS, MAX_KEPT_CHARACTERS, REQUEST_HEADER, REQUEST_HEADER_VALUE, type DecisionTarget, type DerivedReadAnswer, type ReviewSource } from "../shared/api.ts";

export type * from "../shared/api.ts";
export { REQUEST_HEADER_VALUE };

/** Far beyond any batch measured, at about 110 bytes a story. */
const MAX_DECISION_TARGETS = 100_000;

/**
 * The errors a request can cause, and their statuses. An error with any other code is ours, so its
 * message stays in the server's log.
 */
const ERROR_STATUS: Readonly<Record<string, ContentfulStatusCode>> = {
  "bad-batch-id": 400,
  "bad-request": 400,
  "bad-config": 500,
  "unknown-batch": 404,
  "unknown-story": 404,
  "render-busy": 409,
  "render-failed": 409,
  "stale-decision": 409,
  "no-actor": 409,
  "not-signed-in": 401,
  "may-not-approve": 403,
  "read-only": 403,
  "batch-not-finished": 409,
  "derived-too-large": 413,
  "storage-refused": 413,
  "body-too-large": 413,
};

class BadRequest extends Error {
  readonly code = "bad-request";
}

function derivedTag(tag: unknown): string {
  if (typeof tag !== "string" || !isDerivedTag(tag)) throw new BadRequest("tag must name a kind of derived blob, such as diff-1.");
  return tag;
}

/**
 * Another site can't frame the page to steer a click, or embed an image to learn it exists, and
 * nothing else on the page may load from anywhere else, but for frames of a hosted Storybook. With a
 * `scriptNonce`, inline scripts that carry it may run.
 */
export const pageHeaders = (storybookOrigin?: string, scriptNonce?: string): MiddlewareHandler =>
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      ...(scriptNonce === undefined ? {} : { scriptSrc: ["'self'", `'nonce-${scriptNonce}'`] }),
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      ...(storybookOrigin === undefined ? {} : { frameSrc: [storybookOrigin] }),
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"],
    },
    crossOriginResourcePolicy: "same-origin",
    // Tells other sites nothing, as `no-referrer` does, under which a browser posts even this site's own form with `Origin: null`.
    referrerPolicy: "same-origin",
    xFrameOptions: "DENY",
    // Says nothing over plain HTTP. A hosted deployment's edge decides this one.
    strictTransportSecurity: false,
  });

/**
 * Refuses a request from any origin but the one given, and any change a form or another site's page
 * could cause: a form can't send this header or this type, and a page's fetch can't without a
 * preflight, which gets no CORS headers from here.
 */
export function sameOriginWrites(allowedOrigin: (context: Context) => string): MiddlewareHandler {
  const origin = sameOrigin(allowedOrigin);
  return (context, next) =>
    origin(context, async () => {
      const { method } = context.req;
      const contentType = context.req.header("content-type")?.split(";")[0]?.trim();
      if (method !== "GET" && method !== "HEAD" && (context.req.header(REQUEST_HEADER) !== REQUEST_HEADER_VALUE || contentType !== "application/json")) {
        context.res = context.json(failure("bad-request-kind", "A change must come from the review page."), 403);
        return;
      }
      await next();
    });
}

/** Refuses a request from any origin but the one given. */
export function sameOrigin(allowedOrigin: (context: Context) => string): MiddlewareHandler {
  return async (context, next) => {
    const origin = context.req.header("origin");
    if (origin !== undefined && origin !== allowedOrigin(context)) {
      return context.json(failure("bad-origin", "This server doesn't answer other sites."), 403);
    }
    await next();
  };
}

/** A JSON object of at most `most` bytes, read no further than that. */
async function jsonBody(context: Context, most: number): Promise<Record<string, unknown>> {
  const body = await boundedJson(context, most, () => coded("body-too-large", `This server takes request bodies of at most ${most} bytes.`));
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new BadRequest("The request body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

/**
 * The routes under `/api`, which never answer with anything but JSON or an image. Given one source
 * for a server's whole life, or a way to find the one a request is for.
 */
export function createReviewApi(given: ReviewSource | ((context: Context) => Promise<ReviewSource>)): Hono {
  const sourceOf = typeof given === "function" ? given : async () => given;
  const api = new Hono();

  api.onError((error, context) => {
    const code = (error as { code?: unknown }).code;
    // Its own keys only, since an error's code can be anything, such as `constructor`.
    if (typeof code === "string" && Object.hasOwn(ERROR_STATUS, code)) return context.json(failure(code, error.message), ERROR_STATUS[code]!);
    // `errorCodes` logs it, under the code the person sees.
    return context.json(INTERNAL_ERROR, 500);
  });

  api.use(noStoreByDefault);

  api.get("/stories", async (context) => context.json(await (await sourceOf(context)).storiesView()));
  api.get("/reviews", async (context) => context.json({ reviews: await (await sourceOf(context)).reviews() }));
  api.post("/renders", async (context) => {
    const { stories } = await jsonBody(context, SYNC_LIMITS.jsonBytes);
    if (!Array.isArray(stories) || stories.length === 0 || stories.length > MAX_DECISION_TARGETS || !stories.every((story) => typeof story === "string" && story !== "")) {
      throw new BadRequest("stories must list the stories to render.");
    }
    return context.json(await (await sourceOf(context)).render(stories as string[]));
  });
  api.get("/renders/progress", async (context) => context.json({ progress: await (await sourceOf(context)).renderProgress() }));
  api.get("/batches/:batchId", async (context) => context.json(await (await sourceOf(context)).batchView(context.req.param("batchId"))));
  api.get("/batches/:batchId/context", async (context) => context.json(await (await sourceOf(context)).batchContext(context.req.param("batchId"))));
  api.get("/batches/:batchId/unchanged", async (context) =>
    context.json({ rows: await (await sourceOf(context)).unchanged(context.req.param("batchId")) }),
  );

  api.get("/batches/:batchId/approved-since", async (context) => context.json(await (await sourceOf(context)).approvedSince(context.req.param("batchId"))));
  api.get("/batches/:batchId/since-base", async (context) => context.json(await (await sourceOf(context)).sinceBase(context.req.param("batchId"))));

  api.post("/batches/:batchId/decisions", async (context) => {
    const { decision, renders } = await jsonBody(context, SYNC_LIMITS.jsonBytes);
    if (decision !== "approved" && decision !== "undone") {
      throw new BadRequest('decision must be "approved" or "undone".');
    }
    const source = await sourceOf(context);
    if (!Array.isArray(renders) || renders.length === 0 || renders.length > MAX_DECISION_TARGETS) {
      throw new BadRequest("renders must list the images to decide on.");
    }
    const targets = renders.map((target: unknown): DecisionTarget => {
      const { story, imageHash, goldenHash } = (target ?? {}) as Record<string, unknown>;
      if (typeof story !== "string" || story === "" || (imageHash !== null && (typeof imageHash !== "string" || !isImageHash(imageHash)))) {
        throw new BadRequest("Each render needs a story, and an image hash or null.");
      }
      if (goldenHash === undefined) return { story, imageHash };
      if (goldenHash !== null && (typeof goldenHash !== "string" || !isImageHash(goldenHash))) {
        throw new BadRequest("A reference must be an image hash or null.");
      }
      return { story, imageHash, goldenHash };
    });
    return context.json(await source.decide(context.req.param("batchId"), decision, targets));
  });

  api.get("/session", async (context) => {
    const known = context.req.query("version");
    if (known !== undefined && !/^\d{1,15}$/.test(known)) throw new BadRequest("version must be one a session read gave.");
    return context.json(await (await sourceOf(context)).session(known === undefined ? undefined : Number(known)));
  });
  api.put("/kept/:key", async (context) => {
    const key = context.req.param("key");
    if (!isKeptKey(key)) throw new BadRequest("That isn't a key this page keeps.");
    const badValue = () => new BadRequest(`value must be text of at most ${MAX_KEPT_CHARACTERS} characters, or null.`);
    // Room for the longest value even with every character escaped, read no further than that.
    const body = await boundedJson(context, MAX_KEPT_CHARACTERS * 6 + 64, badValue);
    if (typeof body !== "object" || body === null || !("value" in body)) throw new BadRequest("The request body must be { value }.");
    const source = await sourceOf(context);
    const { value } = body;
    if (value !== null && (typeof value !== "string" || value.length > MAX_KEPT_CHARACTERS)) throw badValue();
    await source.keep(key, value);
    return context.json({ kept: true });
  });

  api.get("/images/:hash", async (context) => {
    const hash = context.req.param("hash");
    if (!isImageHash(hash)) return context.json(failure("bad-image-hash", "That isn't an image hash."), 400);
    const bytes = await (await sourceOf(context)).image(hash);
    return bytes === null ? context.json(failure("unknown-image", "This store doesn't hold that image."), 404) : imageResponse(context, bytes);
  });

  // A POST only to carry a list, and it changes nothing. A page asks for a batch's records at once.
  api.post("/derived/read", async (context) => {
    const { tag, pairs } = await jsonBody(context, SYNC_LIMITS.hashesBytes);
    if (!Array.isArray(pairs) || pairs.length > MAX_DERIVED_PAIRS) throw new BadRequest(`pairs must be a list of at most ${MAX_DERIVED_PAIRS}.`);
    const asked = pairs.map((pair: unknown): ImagePair => {
      const { current, golden } = (pair ?? {}) as Record<string, unknown>;
      if (typeof current !== "string" || !isImageHash(current) || typeof golden !== "string" || !isImageHash(golden)) {
        throw new BadRequest("Each pair needs a current and a golden image hash.");
      }
      return { current, golden };
    });
    const found = await (await sourceOf(context)).derived(derivedTag(tag), asked);
    const decoder = new TextDecoder();
    const held = asked.flatMap((pair, at) => {
      const bytes = found[at];
      return bytes === null || bytes === undefined ? [] : [{ ...pair, text: decoder.decode(bytes) }];
    });
    return context.json({ held } satisfies DerivedReadAnswer);
  });

  // What a page worked out of a pair, kept as it's sent and never read here, as the sync routes keep what a push sends.
  api.put("/derived/:current/:golden/:tag", async (context) => {
    const { current, golden, tag } = context.req.param();
    if (!isImageHash(current) || !isImageHash(golden)) return context.json(failure("bad-image-hash", "That isn't an image hash."), 400);
    const kept = derivedTag(tag);
    const most = SYNC_LIMITS.derivedBytes;
    const bytes = await boundedBody(context, most, () => coded("derived-too-large", `This server takes derived blobs of at most ${most} bytes.`));
    await (await sourceOf(context)).keepDerived({ current, golden }, kept, bytes);
    return context.json({ stored: true });
  });

  // A capture of a live story, kept as any image is, for an agent to open by its hash: docs/specs/feedback.md -> Live notes.
  api.post("/captures", async (context) => {
    const png = await boundedBody(context, MAX_CAPTURE_BYTES, () => coded("body-too-large", `This server takes captures of at most ${MAX_CAPTURE_BYTES} bytes.`));
    const source = await sourceOf(context);
    try {
      if (checkImageFile(png).format !== "PNG") throw new BadRequest("A capture must be a PNG.");
      return context.json({ imageHash: await source.keepCapture(png) });
    } catch (error) {
      if (error instanceof ImageDecodeError) throw new BadRequest("That isn't a PNG that can be decoded.");
      throw error;
    }
  });

  // Here rather than `notFound`, which a parent app's own routes would come before.
  api.all("*", (context) => context.json(failure("not-found", "No such route."), 404));

  return api;
}
