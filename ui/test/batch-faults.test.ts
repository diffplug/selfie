import { afterEach, describe, expect, test, vi } from "vitest";
import type { BatchView, DecisionTarget } from "../src/shared/api.ts";
import { hooks, run } from "./hookRunner.ts";

/** What can go wrong with one request: whether the server acted on it, and what reached the page. */
type Fault = "none" | "rejected" | "lost" | "cut" | "500" | "429";
const ACTED: Record<Fault, boolean> = { none: true, rejected: false, lost: true, cut: true, "500": false, "429": false };

/**
 * A local server holding one batch's decisions, as `useBatch` reads and changes them, which answers its next request
 * with `next` and every one after as it should.
 */
function batchServer() {
  const decisions = new Map<string, "approved" | "undone">();
  const server = { next: "none" as Fault, decisions };
  const view = (): BatchView =>
    ({
      batch: { id: "b1" },
      rows: ["a", "b"].map((story) => ({ story, imageHash: `${story}1`, goldenHash: `${story}0`, decision: decisions.has(story) ? { decision: decisions.get(story), actor: "ned", at: 1 } : null })),
    }) as unknown as BatchView;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const fault = server.next;
      server.next = "none";
      if (fault === "rejected") throw new TypeError("Failed to fetch");
      if (fault === "500") return json(500, { error: { code: "internal", message: "Something went wrong." } });
      if (fault === "429") return json(429, { error: { code: "rate-limited", message: "Too many requests." } });
      if (url === "/api/batches/b1/decisions") {
        const { decision, renders } = JSON.parse(init!.body as string) as { decision: "approved" | "undone"; renders: DecisionTarget[] };
        for (const { story } of renders) decisions.set(story, decision);
      } else if (url !== "/api/batches/b1") {
        return json(404, { error: { code: "not-found", message: "Not here." } });
      }
      if (fault === "lost") throw new TypeError("Failed to fetch");
      if (fault === "cut") return new Response(new ReadableStream({ start: (controller) => controller.error(new TypeError("network error")) }), { status: 200 });
      return json(200, view());
    }),
  );
  return server;
}

/** Lets every answer and the draws it starts settle. */
const settled = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve));
};

async function batchPage() {
  vi.resetModules();
  vi.doMock("react", () => hooks);
  vi.stubGlobal("window", { addEventListener: () => undefined, removeEventListener: () => undefined });
  const { useBatch } = await import("../src/client/hooks.ts");
  const { unrecorded } = await import("../src/client/unrecorded.ts");
  const page = run(() => useBatch("b1"));
  await settled();
  return { page, unrecorded, useBatch };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("react");
});

const decisionOf = (view: BatchView | null, story: string) => view?.rows.find((row) => row.story === story)?.decision?.decision ?? null;

describe("a decision under a fault", () => {
  // The root test command runs every package in parallel, and a timeout does not cancel this test's pending mutation.
  test.each(Object.keys(ACTED) as Fault[])("%s: the page ends showing what the server holds, and says it failed only if it did", async (fault) => {
    const server = batchServer();
    const { page, unrecorded } = await batchPage();
    expect(decisionOf(page.current().view, "a")).toBeNull();
    server.next = fault;
    const recorded = await page.current().decide("approved", [{ story: "a", imageHash: "a1" }]);
    await settled();
    const acted = ACTED[fault];
    expect(server.decisions.get("a") ?? null).toBe(acted ? "approved" : null);
    expect(decisionOf(page.current().view, "a")).toBe(acted ? "approved" : null);
    expect(recorded).toBe(acted);
    expect(unrecorded().map(({ stories }) => stories)).toEqual(acted ? [] : [["a"]]);
    expect(page.current().busy).toBe(false);
    page.unmount();
  }, 15_000);
});

describe("decisions on their way", () => {
  test("each is sent once the one before has its answer, and each answer shows", async () => {
    const server = batchServer();
    const { page } = await batchPage();
    // The server holds its answers until they're let go.
    const answer = vi.mocked(fetch).getMockImplementation()!;
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    vi.mocked(fetch).mockImplementation(async (...asked) => {
      await held;
      return answer(...asked);
    });
    const sent = vi.mocked(fetch).mock.calls.length;
    const first = page.current().decide("approved", [{ story: "a", imageHash: "a1" }]);
    const second = page.current().decide("approved", [{ story: "b", imageHash: "b1" }]);
    await settled();
    expect(vi.mocked(fetch).mock.calls.length - sent).toBe(1);
    expect(page.current().busy).toBe(true);
    letGo();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    await settled();
    expect([...server.decisions.keys()]).toEqual(["a", "b"]);
    expect(decisionOf(page.current().view, "b")).toBe("approved");
    expect(page.current().busy).toBe(false);
    page.unmount();
  });

  test("one that didn't go through is said until the same stories' next goes through", async () => {
    const server = batchServer();
    const { page, unrecorded } = await batchPage();
    server.next = "500";
    expect(await page.current().decide("approved", [{ story: "a", imageHash: "a1" }])).toBe(false);
    expect(await page.current().decide("approved", [{ story: "b", imageHash: "b1" }])).toBe(true);
    expect(unrecorded().map(({ stories }) => stories)).toEqual([["a"]]);
    expect(await page.current().decide("approved", [{ story: "a", imageHash: "a1" }])).toBe(true);
    expect(unrecorded()).toEqual([]);
    page.unmount();
  });

  test("a page that comes back while its decision is on its way reads it once it's through", async () => {
    batchServer();
    const { page, useBatch } = await batchPage();
    // The server holds a decision until it's let go, and answers a read at once.
    const answer = vi.mocked(fetch).getMockImplementation()!;
    let letGo!: () => void;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    vi.mocked(fetch).mockImplementation(async (...asked) => {
      if (String(asked[0]).endsWith("/decisions")) await held;
      return answer(...asked);
    });
    const sent = page.current().decide("approved", [{ story: "a", imageHash: "a1" }]);
    await settled();
    page.unmount();
    const again = run(() => useBatch("b1"));
    await settled();
    letGo();
    expect(await sent).toBe(true);
    await settled();
    expect(decisionOf(again.current().view, "a")).toBe("approved");
    again.unmount();
  });
});
