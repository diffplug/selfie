import { describe, expect, test, vi } from "vitest";
import { DIFF_TAG } from "../src/shared/derived.ts";
import { fetchDerived, RequestError } from "../src/client/api.ts";
import { workThrough } from "../src/client/crosscuts.ts";

const answered = (status: number) => new RequestError("bad-response", `The server answered ${status}.`, null, status);
const noWait = async () => undefined;

/** Work that fails each item with what `failures` lists for it, one per try, and then passes. */
function failing(failures: Record<string, readonly Error[]>) {
  const tries: string[] = [];
  const work = async (item: string) => {
    const at = tries.filter((tried) => tried === item).length;
    tries.push(item);
    const failure = failures[item]?.[at];
    if (failure !== undefined) throw failure;
  };
  return { tries, work };
}

describe("workThrough", () => {
  test("tries again whatever a busy or broken server or a dropped connection refused, and passes it once it works", async () => {
    const { tries, work } = failing({ busy: [answered(429)], broken: [answered(500), answered(503)], dropped: [new RequestError("unreachable", "Can't reach Selfie.")] });
    const waits: number[] = [];
    const failed = await workThrough(["busy", "broken", "dropped", "fine"], work, { wait: async (ms) => void waits.push(ms) });
    expect(failed).toEqual([]);
    expect(tries.filter((item) => item === "broken")).toHaveLength(3);
    expect(waits.sort((a, b) => a - b)).toEqual([500, 500, 500, 2_000]);
  });

  test("tries again a read whose answer was cut off part way, as the connection dropping", async () => {
    const pair = { current: "a".repeat(64), golden: "b".repeat(64) };
    const whole = JSON.stringify({ held: [{ ...pair, text: "kept" }] });
    let asked = 0;
    // The first two answers end with half their bytes sent.
    const answer = () => {
      const cut = ++asked <= 2;
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sent) controller.enqueue(new TextEncoder().encode(cut ? whole.slice(0, whole.length / 2) : whole));
          else if (cut) controller.error(new TypeError("terminated"));
          else controller.close();
          sent = true;
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    };
    vi.stubGlobal("fetch", vi.fn(async () => answer()));
    try {
      const read: unknown[] = [];
      const failed = await workThrough([pair], async (one) => void read.push(...(await fetchDerived(DIFF_TAG, [one]))), { wait: noWait });
      expect(failed).toEqual([]);
      expect(asked).toBe(3);
      expect(read).toEqual([{ ...pair, text: "kept" }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("gives back what never worked, after a few tries, and what can't work later, at once", async () => {
    const { tries, work } = failing({ busy: Array(5).fill(answered(429)), missing: [answered(404)], undecodable: [new Error("The source image cannot be decoded.")] });
    const failed = await workThrough(["busy", "missing", "fine", "undecodable"], work, { wait: noWait });
    expect([...failed].sort()).toEqual(["busy", "missing", "undecodable"]);
    expect(tries.filter((item) => item === "busy")).toHaveLength(3);
    expect(tries.filter((item) => item === "missing")).toHaveLength(1);
  });

  test("says how far through it is, counting what failed", async () => {
    const shares: number[] = [];
    const { work } = failing({ missing: [answered(404)] });
    await workThrough(["missing", "b", "c", "d"], work, { done: (share) => shares.push(share), wait: noWait });
    expect(shares.sort()).toEqual([0.25, 0.5, 0.75, 1]);
  });

  test("starts nothing once stopped, and says nothing more, nor gives back what it didn't try", async () => {
    const shares: number[] = [];
    const tried: string[] = [];
    let stopped = false;
    const failed = await workThrough(
      ["a", "b", "c", "d", "e", "f"],
      async (item) => {
        tried.push(item);
        stopped = true;
      },
      { stopped: () => stopped, done: (share) => shares.push(share), wait: noWait },
    );
    expect(tried).toEqual(["a"]);
    expect(failed).toEqual([]);
    expect(shares).toEqual([]);
  });
});
