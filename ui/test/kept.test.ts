import { afterEach, describe, expect, test, vi } from "vitest";
import { hooks, run } from "./hookRunner.ts";

/** The scope a local server gives its pages, the project's directory's name. */
const SCOPE = "github-com-acme-widgets-1a2b3c4d";
const KEY = `selfie:notes:${SCOPE}:branch:main`;

/** What listening to a kept value heard, counted where React would draw again. */
let heard = 0;

/** A page's document, as the Worker serves it in the cloud, naming its base, or as a local server does, naming its scope. */
const documentOf = (hosted: boolean) => {
  const metas: Record<string, string> = hosted ? { "selfie-base": "/acme/widgets" } : { "selfie-scope": SCOPE, "selfie-folder": "widgets" };
  const querySelector = (selector: string) => {
    const content = Object.entries(metas).find(([name]) => selector === `meta[name="${name}"]`)?.[1];
    return content === undefined ? null : { getAttribute: () => content };
  };
  return { hidden: false, querySelector };
};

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
  vi.stubGlobal("document", documentOf(hosted));
  vi.stubGlobal("window", { addEventListener: () => undefined });
  return import("../src/client/kept.ts");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("react");
});

/**
 * A local server that keeps what it's sent, and answers 500 while told to, or keeps it and drops the connection before
 * answering, each change once `slow` lets it. What it holds has a new version whenever it changes, and a read sends it
 * only to a page that hasn't that version. `readAgain` is the page's own read, as its timer would start it, and waits
 * for the answer.
 */
function localServer(held: Record<string, string> = {}) {
  const server = { held, latestBatchId: null as string | null, sessionFails: false, keepFails: false, answerLost: false, slow: Promise.resolve(), puts: [] as string[], reads: [] as string[], readAgain: async () => undefined as void };
  let last = { text: JSON.stringify(held), version: 1 };
  const version = () => {
    const text = JSON.stringify(server.held);
    if (text !== last.text) last = { text, version: last.version + 1 };
    return last.version;
  };
  const answer = (fails: boolean, body: unknown) =>
    new Response(JSON.stringify(fails ? { error: { code: "internal", message: "Something went wrong." } } : body), { status: fails ? 500 : 200, headers: { "content-type": "application/json" } });
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/session")) {
        try {
          server.reads.push(url);
          const known = new URL(url, "http://localhost").searchParams.get("version");
          const current = version();
          return answer(server.sessionFails, { latestBatchId: server.latestBatchId, version: current, kept: known === String(current) ? null : { ...server.held } });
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
      if (server.answerLost) throw new TypeError("Failed to fetch");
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

/** A change that adds `n` to a kept list of numbers unless it's there, as a note is added to a kept list of notes. */
const add =
  (n: number) =>
  (now: string | null): string => {
    const held = JSON.parse(now ?? "[]") as number[];
    return JSON.stringify(held.includes(n) ? held : [...held, n]);
  };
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

  test("is read by the version the page has, and stays as it was while the server says that hasn't changed, as a newer batch comes", async () => {
    const server = localServer({ [KEY]: "[1]" });
    const { kept, startKeeping, useSession } = await page({ hosted: false });
    await startKeeping();
    await server.readAgain();
    expect(server.reads).toEqual(["/api/session", "/api/session?version=1"]);
    expect(kept.get(KEY)).toBe("[1]");
    expect(await kept.change(KEY, add(2))).toBeNull();
    await server.readAgain();
    await server.readAgain();
    expect(server.reads.slice(2)).toEqual(["/api/session?version=1", "/api/session?version=2"]);
    expect(kept.get(KEY)).toBe("[1,2]");
    server.latestBatchId = "b2";
    await server.readAgain();
    expect(useSession()).toEqual({ latestBatchId: "b2" });
    expect(kept.get(KEY)).toBe("[1,2]");
  });

  test("isn't said to be unkept once a read finds the server has it, though what the server holds hasn't changed", async () => {
    const server = localServer({ [KEY]: "[1]" });
    const { kept, startKeeping, useUnkept } = await page({ hosted: false });
    await startKeeping();
    server.keepFails = true;
    expect(await kept.change(KEY, add(1))).toMatchObject({ status: 500 });
    expect(useUnkept(KEY)).toBe(true);
    await server.readAgain();
    expect(server.reads.at(-1)).toBe("/api/session?version=1");
    expect(useUnkept(KEY)).toBe(false);
  });

  test("is only in memory on a page that never started keeping, as a story in Storybook", async () => {
    const server = localServer();
    const { kept } = await page({ hosted: false });
    expect(await kept.change(KEY, to("a note"))).toBeNull();
    expect(kept.get(KEY)).toBe("a note");
    expect(server.puts).toEqual([]);
  });
});

describe("notes a local page keeps", () => {
  /** A note as `who` wrote it at `at`, numbered `id`. */
  const note = (who: string, at: number, id: number) => ({ id, story: "button--primary", batchId: "b1", imageHash: "h1", renderedHash: "h1", removed: false, box: null, text: `From ${who}.`, at });
  const said = (text: string | null) => (JSON.parse(text ?? "[]") as { readonly id: number; readonly text: string }[]).map(({ id, text }) => `${id}: ${text}`);

  /** The page's notes, changed as `useFeedback` changes them. */
  async function notesPage() {
    const { kept, startKeeping } = await page({ hosted: false });
    const { adding, notesOf, removing } = await import("../src/shared/notes.ts");
    await startKeeping();
    const notes = () => notesOf(kept.get(KEY));
    const change = (next: (all: ReturnType<typeof notesOf>) => ReturnType<typeof notesOf>) => kept.change(KEY, (now) => JSON.stringify(next(notesOf(now))));
    return {
      notes,
      add: (who: string, at: number) => change(adding(note(who, at, 0), Math.max(0, ...notes().map(({ id }) => id)) + 1)),
      remove: (id: number) => change(removing(notes().find((kept) => kept.id === id)!)),
    };
  }

  test("deleted and not kept, stays deleted, and leaves another tab's note with its number alone", async () => {
    const server = localServer({ [KEY]: "[]" });
    const page = await notesPage();
    server.keepFails = true;
    await page.add("this tab", 10);
    expect(said(JSON.stringify(page.notes()))).toEqual(["1: From this tab."]);
    expect(await page.remove(1)).toMatchObject({ status: 500 });
    server.held[KEY] = JSON.stringify([note("another tab", 20, 1)]);
    await server.readAgain();
    expect(said(JSON.stringify(page.notes()))).toEqual(["1: From another tab."]);
    server.keepFails = false;
    expect(await page.add("this tab again", 30)).toBeNull();
    expect(said(server.held[KEY]!)).toEqual(["1: From another tab.", "2: From this tab again."]);
  });

  test("not kept, keeps its number through what another tab did, unless that tab gave the number to a note of its own", async () => {
    const server = localServer({ [KEY]: JSON.stringify([note("another tab", 1, 1), note("another tab", 2, 2)]) });
    const page = await notesPage();
    server.keepFails = true;
    await page.add("this tab", 10);
    server.held[KEY] = JSON.stringify([note("another tab", 1, 1)]);
    await server.readAgain();
    expect(said(JSON.stringify(page.notes()))).toEqual(["1: From another tab.", "3: From this tab."]);
    server.held[KEY] = JSON.stringify([note("another tab", 1, 1), note("another tab", 3, 3)]);
    await server.readAgain();
    expect(said(JSON.stringify(page.notes()))).toEqual(["1: From another tab.", "3: From another tab.", "4: From this tab."]);
  });

  test("kept by the server though its answer was lost, is listed once, and kept once by the next change", async () => {
    const server = localServer({ [KEY]: "[]" });
    const page = await notesPage();
    server.answerLost = true;
    expect(await page.add("this tab", 10)).toMatchObject({ code: "unreachable" });
    expect(said(server.held[KEY]!)).toEqual(["1: From this tab."]);
    await server.readAgain();
    expect(said(JSON.stringify(page.notes()))).toEqual(["1: From this tab."]);
    server.answerLost = false;
    expect(await page.add("this tab again", 20)).toBeNull();
    expect(said(server.held[KEY]!)).toEqual(["1: From this tab.", "2: From this tab again."]);
  });
});

describe("the shelf of a local page", () => {
  /** `useFeedback` drawn as the shelf draws it, on a page that has started keeping. */
  async function shelf() {
    vi.resetModules();
    vi.doMock("react", () => hooks);
    vi.stubGlobal("document", documentOf(false));
    vi.stubGlobal("window", { addEventListener: () => undefined });
    const { startKeeping } = await import("../src/client/kept.ts");
    const { useFeedback } = await import("../src/client/keptNotes.ts");
    await startKeeping();
    return run(() => useFeedback({ branch: "main", gitSha: null }));
  }
  const newNote = (text: string) => ({ story: "button--primary", batchId: "b1", imageHash: "h1", renderedHash: "h1", removed: false, box: null, text });
  /** Lets what a change answered be drawn. */
  const drawn = () => new Promise((resolve) => setTimeout(resolve));

  test("stops saying a note wasn't kept once a read finds the server has it, and goes on saying so while the server lacks it", async () => {
    const server = localServer({ [KEY]: "[]" });
    const page = await shelf();
    server.answerLost = true;
    await page.current().add(newNote("Kept, though its answer was lost."));
    await drawn();
    expect(page.current().error).toMatchObject({ code: "unreachable" });
    server.answerLost = false;
    await server.readAgain();
    expect(page.current().notes).toHaveLength(1);
    expect(page.current().error).toBeNull();
    server.keepFails = true;
    await page.current().add(newNote("Never kept."));
    await drawn();
    expect(page.current().error).toMatchObject({ status: 500 });
    server.keepFails = false;
    await server.readAgain();
    expect(page.current().notes).toHaveLength(2);
    expect(page.current().error).toMatchObject({ status: 500 });
    page.unmount();
  });

  test("names its notes from the page, so one written before any read of the server works is on the page at once", async () => {
    const server = localServer({ [KEY]: JSON.stringify([]) });
    server.sessionFails = true;
    const page = await shelf();
    await page.current().add(newNote("Before any read."));
    await drawn();
    expect(page.current().notes.map(({ text }) => text)).toEqual(["Before any read."]);
    expect(page.current().error).toMatchObject({ status: 500 });
    server.sessionFails = false;
    await server.readAgain();
    expect(page.current().notes.map(({ text }) => text)).toEqual(["Before any read."]);
    page.unmount();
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
