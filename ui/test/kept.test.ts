import { afterEach, describe, expect, test, vi } from "vitest";

const KEY = "selfie:notes:";

/** What listening to a kept value heard, counted where React would draw again. */
let heard = 0;

/** The page's module as a page just loaded has it, in the cloud or on someone's own machine. */
async function page({ hosted }: { readonly hosted: boolean }) {
  vi.resetModules();
  heard = 0;
  vi.doMock("react", () => ({
    useSyncExternalStore: (subscribe: (listener: () => void) => unknown, read: () => unknown) => {
      subscribe(() => heard++);
      return read();
    },
  }));
  vi.stubGlobal("document", { hidden: false, querySelector: () => (hosted ? { getAttribute: () => "/acme/widgets" } : null) });
  vi.stubGlobal("window", { addEventListener: () => undefined });
  return import("../src/client/kept.ts");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("react");
});

/**
 * A local server that keeps what it's sent, and answers 500 while told to, each change once `slow` lets it. `readAgain`
 * is the page's own read, as its timer would start it, and waits for the answer.
 */
function localServer(held: Record<string, string> = {}) {
  const server = { held, sessionFails: false, keepFails: false, slow: Promise.resolve(), puts: [] as string[], readAgain: async () => undefined as void };
  const answer = (fails: boolean, body: unknown) =>
    new Response(JSON.stringify(fails ? { error: { code: "internal", message: "Something went wrong." } } : body), { status: fails ? 500 : 200, headers: { "content-type": "application/json" } });
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/session") {
        try {
          return answer(server.sessionFails, { folder: "widgets", latestBatchId: null, kept: { ...server.held } });
        } finally {
          reads++;
        }
      }
      const key = decodeURIComponent(url.slice("/api/kept/".length));
      server.puts.push(key);
      const { keepFails, slow } = server;
      await slow;
      if (keepFails) return answer(true, null);
      const { value } = JSON.parse(init!.body as string) as { value: string | null };
      if (value === null) delete server.held[key];
      else server.held[key] = value;
      return answer(false, { kept: true });
    }),
  );
  vi.stubGlobal("setInterval", (again: () => void) => {
    server.readAgain = async () => {
      const before = reads;
      again();
      await vi.waitFor(() => expect(reads).toBeGreaterThan(before));
      // The answer is taken in the turns after it arrives.
      await new Promise((resolve) => setTimeout(resolve));
    };
  });
  return server;
}

/** A change that adds `n` to a kept list of numbers, as a note is added to a kept list of notes. */
const add =
  (n: number) =>
  (now: string | null): string =>
    JSON.stringify([...(JSON.parse(now ?? "[]") as number[]), n]);
const to = (value: string | null) => () => value;

describe("what a local page keeps", () => {
  test("isn't sent by a page that hasn't read the server, and is made again on what a read that works brings", async () => {
    const server = localServer({ [KEY]: "[1,2,3]" });
    server.sessionFails = true;
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    expect(await kept.change(KEY, add(4))).toMatchObject({ status: 500 });
    expect(kept.get(KEY)).toBe("[4]");
    expect(server.puts).toEqual([]);
    server.sessionFails = false;
    await server.readAgain();
    expect(kept.get(KEY)).toBe("[1,2,3,4]");
    expect(server.held[KEY]).toBe("[1,2,3]");
    expect(await kept.change(KEY, add(5))).toBeNull();
    expect(server.held[KEY]).toBe("[1,2,3,4,5]");
    await server.readAgain();
    expect(kept.get(KEY)).toBe("[1,2,3,4,5]");
  });

  test("is made on what the server holds when a page whose first read failed reads it first", async () => {
    const server = localServer({ [KEY]: "[1,2,3]" });
    server.sessionFails = true;
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    server.sessionFails = false;
    expect(await kept.change(KEY, add(4))).toBeNull();
    expect(server.held[KEY]).toBe("[1,2,3,4]");
  });

  test("stays on the page through later reads when the server didn't take it, made again on what another tab kept", async () => {
    const server = localServer({ [KEY]: "[1]", other: "kept before" });
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    server.keepFails = true;
    expect(await kept.change(KEY, add(2))).toMatchObject({ status: 500 });
    await server.readAgain();
    expect(kept.get(KEY)).toBe("[1,2]");
    expect(kept.get("other")).toBe("kept before");
    server.held[KEY] = "[1,3]";
    await server.readAgain();
    expect(kept.get(KEY)).toBe("[1,3,2]");
  });

  test("stays forgotten through later reads when the server didn't take the forgetting", async () => {
    const server = localServer({ [KEY]: "a note" });
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    server.keepFails = true;
    expect(await kept.change(KEY, to(null))).toMatchObject({ status: 500 });
    await server.readAgain();
    expect(kept.get(KEY)).toBeNull();
  });

  test("is carried, once, by the next change of the same key the server takes, which it then follows again", async () => {
    const server = localServer();
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    server.keepFails = true;
    await kept.change(KEY, add(1));
    server.keepFails = false;
    expect(await kept.change(KEY, add(2))).toBeNull();
    expect(server.held[KEY]).toBe("[1,2]");
    await server.readAgain();
    expect(kept.get(KEY)).toBe("[1,2]");
    server.held[KEY] = "another tab's";
    await server.readAgain();
    expect(kept.get(KEY)).toBe("another tab's");
  });

  test("is sent after the change of the same key before it settles, so the server ends with the later", async () => {
    const server = localServer();
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    let arrive = () => undefined as void;
    server.slow = new Promise((resolve) => (arrive = resolve));
    const earlier = kept.change(KEY, add(1));
    await vi.waitFor(() => expect(server.puts).toEqual([KEY]));
    server.slow = Promise.resolve();
    const later = kept.change(KEY, add(2));
    expect(kept.get(KEY)).toBe("[1,2]");
    await new Promise((resolve) => setTimeout(resolve));
    expect(server.puts).toEqual([KEY]);
    arrive();
    expect(await earlier).toBeNull();
    expect(await later).toBeNull();
    expect(server.held[KEY]).toBe("[1,2]");
  });

  test("is only in memory on a page that never started keeping, as a story in Storybook", async () => {
    const server = localServer();
    const { kept } = await page({ hosted: false });
    expect(await kept.change(KEY, to("a note"))).toBeNull();
    expect(kept.get(KEY)).toBe("a note");
    expect(server.puts).toEqual([]);
  });
});

describe("what a page in the cloud keeps", () => {
  /** This browser's storage, which refuses whatever it's told to. */
  function storage(refuses: { readonly reading: boolean }) {
    const held = new Map<string, string>();
    const refuse = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (refuses.reading ? refuse() : (held.get(key) ?? null)),
      setItem: refuse,
      removeItem: refuse,
    });
    return held;
  }

  test("stays on the page when the browser blocks storage, tells whoever's listening, and says why", async () => {
    storage({ reading: true });
    const { kept, useKept } = await page({ hosted: true });
    expect(useKept(KEY)).toBeNull();
    expect(await kept.change(KEY, to("a note"))).toMatchObject({ code: "storage-refused" });
    expect(kept.get(KEY)).toBe("a note");
    expect(heard).toBe(1);
    expect(await kept.change(KEY, to(null))).toMatchObject({ code: "storage-refused" });
    expect(kept.get(KEY)).toBeNull();
  });

  test("stays on the page when its storage is full, made again on what another tab kept", async () => {
    const held = storage({ reading: false });
    held.set(KEY, "[1]");
    const { kept } = await page({ hosted: true });
    expect(await kept.change(KEY, add(2))).toMatchObject({ code: "storage-refused" });
    expect(kept.get(KEY)).toBe("[1,2]");
    held.set(KEY, "[1,3]");
    expect(kept.get(KEY)).toBe("[1,3,2]");
  });
});
