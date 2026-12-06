import { afterEach, describe, expect, test, vi } from "vitest";
import type { ImagePair } from "selfie-store";
import { DIFF_TAG } from "../src/shared/derived.ts";
import { fetchBatch, fetchDerived, fetchImage, mightPassLater, postDecision, RequestError } from "../src/client/api.ts";
import { decoded } from "../src/client/pixels.ts";
import { asRequestError } from "../src/client/request-error.ts";

const PAIR: ImagePair = { current: "a".repeat(64), golden: "b".repeat(64) };

/** A server whose answer has this status, and whose connection drops part of the way through its body. */
const cutOff = (status = 200) => {
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) return controller.error(new TypeError("terminated"));
      sent = true;
      controller.enqueue(new TextEncoder().encode('{"held":[{"curr'));
    },
  });
  return new Response(body, { status, headers: { "content-type": "application/json" } });
};

const answering = (answer: (init: RequestInit | undefined) => Response | Promise<Response>) => vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => answer(init)));

describe("a request", () => {
  afterEach(() => void vi.unstubAllGlobals());

  test("fails as a server that couldn't be reached when its answer is cut off before its end, so it can be asked again", async () => {
    answering(() => cutOff());
    for (const ask of [() => fetchBatch("b1", new AbortController().signal), () => fetchDerived(DIFF_TAG, [PAIR]), () => postDecision("b1", "approved", []), () => fetchImage("/api/images/a")]) {
      const error = await ask().catch((failed: unknown) => failed);
      expect(error).toBeInstanceOf(RequestError);
      expect(error).toMatchObject({ code: "unreachable", status: null });
      expect(mightPassLater(error)).toBe(true);
    }
  });

  test("fails the same way for an image the differ fetches", async () => {
    answering(() => cutOff());
    vi.stubGlobal("createImageBitmap", () => {
      throw new Error("An image that never came whole was decoded.");
    });
    const error = await decoded("/api/images/a").catch((failed: unknown) => failed);
    expect(error).toMatchObject({ code: "unreachable" });
    expect(mightPassLater(error)).toBe(true);
  });

  test("fails for good when a whole answer isn't what the server sends", async () => {
    answering(() => new Response("<html>A proxy's page</html>", { status: 200 }));
    const error = await fetchBatch("b1", new AbortController().signal).catch((failed: unknown) => failed);
    expect(error).toMatchObject({ code: "bad-response", status: 200, message: "The server answered 200." });
    expect(mightPassLater(error)).toBe(false);
  });

  test("says what the server refused with, and with what it answered an image it doesn't have", async () => {
    answering(() => Response.json({ error: { code: "unknown-batch", message: "No such batch.", id: "e1" } }, { status: 404 }));
    await expect(fetchBatch("b1", new AbortController().signal)).rejects.toMatchObject({ code: "unknown-batch", message: "No such batch.", id: "e1", status: 404 });
    await expect(fetchImage("/api/images/a")).rejects.toMatchObject({ code: "bad-response", status: 404 });
  });

  test("that failed with something thrown that isn't an error still has words for the page", () => {
    expect(asRequestError("the socket closed")).toMatchObject({ code: "unexpected", message: "the socket closed" });
    expect(asRequestError(new TypeError("no such thing"))).toMatchObject({ code: "unexpected", message: "no such thing" });
    const refused = new RequestError("unknown-batch", "No such batch.");
    expect(asRequestError(refused)).toBe(refused);
  });

  test("fails as called off, and not as a server out of reach, when it's aborted while its answer comes", async () => {
    const controller = new AbortController();
    const called = new DOMException("This operation was aborted", "AbortError");
    answering((init) => {
      expect(init?.signal).toBe(controller.signal);
      let sent = false;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(stream) {
            if (!sent) {
              sent = true;
              return stream.enqueue(new TextEncoder().encode("{"));
            }
            controller.abort();
            stream.error(called);
          },
        }),
      );
    });
    expect(await fetchBatch("b1", controller.signal).catch((failed: unknown) => failed)).toBe(called);
  });
});
