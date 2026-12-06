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

describe("what a local page keeps", () => {
  test("is sent to the server by a page whose first read failed, and is there after a read that works", async () => {
    const server = localServer();
    server.sessionFails = true;
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    expect(await kept.set(KEY, "a note")).toBeNull();
    expect(server.held).toEqual({ [KEY]: "a note" });
    server.sessionFails = false;
    await server.readAgain();
    expect(kept.get(KEY)).toBe("a note");
  });

  test("says why when the server can't be read and doesn't take the change either", async () => {
    const server = localServer();
    server.sessionFails = true;
    server.keepFails = true;
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    expect(await kept.set(KEY, "a note")).toMatchObject({ status: 500 });
    expect(server.puts).toEqual([KEY]);
  });

  test("stays on the page through later reads when the server didn't take it", async () => {
    const server = localServer({ other: "kept before" });
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    server.keepFails = true;
    expect(await kept.set(KEY, "a note")).toMatchObject({ status: 500 });
    await server.readAgain();
    expect(kept.get(KEY)).toBe("a note");
    expect(kept.get("other")).toBe("kept before");
  });

  test("stays forgotten through later reads when the server didn't take the forgetting", async () => {
    const server = localServer({ [KEY]: "a note" });
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    server.keepFails = true;
    expect(await kept.set(KEY, null)).toMatchObject({ status: 500 });
    await server.readAgain();
    expect(kept.get(KEY)).toBeNull();
  });

  test("follows the server again once it takes a later change of the same key", async () => {
    const server = localServer();
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    server.keepFails = true;
    await kept.set(KEY, "a note");
    server.keepFails = false;
    expect(await kept.set(KEY, "two notes")).toBeNull();
    server.held[KEY] = "another tab's";
    await server.readAgain();
    expect(kept.get(KEY)).toBe("another tab's");
  });

  test("stays on the page when the server didn't take it, though an earlier change of the same key is taken after", async () => {
    const server = localServer();
    const { kept, startKeeping } = await page({ hosted: false });
    await startKeeping();
    let arrive = () => undefined as void;
    server.slow = new Promise((resolve) => (arrive = resolve));
    const earlier = kept.set(KEY, "a note");
    server.slow = Promise.resolve();
    server.keepFails = true;
    expect(await kept.set(KEY, "two notes")).toMatchObject({ status: 500 });
    arrive();
    expect(await earlier).toBeNull();
    await server.readAgain();
    expect(kept.get(KEY)).toBe("two notes");
  });

  test("is only in memory on a page that never started keeping, as a story in Storybook", async () => {
    const server = localServer();
    const { kept } = await page({ hosted: false });
    expect(await kept.set(KEY, "a note")).toBeNull();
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
    expect(await kept.set(KEY, "a note")).toMatchObject({ code: "storage-refused" });
    expect(kept.get(KEY)).toBe("a note");
    expect(heard).toBe(1);
    expect(await kept.set(KEY, null)).toMatchObject({ code: "storage-refused" });
    expect(kept.get(KEY)).toBeNull();
  });

  test("stays on the page, over what the browser has, when its storage is full", async () => {
    const held = storage({ reading: false });
    held.set(KEY, "kept before");
    const { kept } = await page({ hosted: true });
    expect(await kept.set(KEY, "a note")).toMatchObject({ code: "storage-refused" });
    expect(kept.get(KEY)).toBe("a note");
  });
});
