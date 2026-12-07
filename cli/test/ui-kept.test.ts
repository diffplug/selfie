// What local pages keep past a restart of their server, shared by every server, and the folder a page is on.
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createLocalApp } from "selfie-ui/local";
import { notesKey } from "selfie-ui/notes";
import { describe, expect, test, vi } from "vitest";
import { keptIn } from "../src/kept.ts";
import { localStorageDirectory, oldKeptFile } from "../src/paths.ts";
import { openProject } from "../src/project.ts";
import { localReviewSource, moveOldKept } from "../src/ui.ts";
import { git } from "./support.ts";
import { clientDir, get, h, HOST, PAGE_HEADERS, project, put, review, PORT } from "./ui-support.ts";

// Passes every call through, unless a test says otherwise, so a test can put writes between two steps of a read.
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, readFile: vi.fn(real.readFile), link: vi.fn(real.link) };
});

interface Session {
  folder: string;
  scope: string;
  latestBatchId: string | null;
  version: number;
  kept: Record<string, string> | null;
}
const session = async (version?: number) => (await (await get(version === undefined ? "/api/session" : `/api/session?version=${version}`)).json()) as Session;
const keep = (key: string, value: unknown) => put(`/api/kept/${encodeURIComponent(key)}`, JSON.stringify({ value }));
const directory = () => localStorageDirectory(h.home);
const store = () => keptIn(directory());
const versions = async () => (await readdir(directory())).filter((name) => name.endsWith(".json")).sort();

describe("a page's session", () => {
  test("names only the folder, its project's scope, and the newest batch recorded on its branch", async () => {
    expect(await session()).toEqual({ folder: path.basename(h.repo), scope: path.basename(project.directory), latestBatchId: null, version: 0, kept: {} });
    h.stories = [{ id: "a" }];
    const { json } = await review();
    expect((await session()).latestBatchId).toBe(json.batchId);
  });

  test("keeps a value until it's forgotten, and past a restart of the server", async () => {
    expect((await keep("selfie:notes:a", "[1]")).status).toBe(200);
    expect((await keep("selfie:notes-open", "1")).status).toBe(200);
    expect((await session()).kept).toEqual({ "selfie:notes:a": "[1]", "selfie:notes-open": "1" });
    expect((await keep("selfie:notes-open", null)).status).toBe(200);

    const restarted = createLocalApp({ source: localReviewSource(project), port: () => PORT, clientDir });
    const again = await restarted.request("/api/session", { headers: { host: HOST } });
    expect(((await again.json()) as Session).kept).toEqual({ "selfie:notes:a": "[1]" });
  });

  test("takes a key holding any branch's name, and refuses one that isn't the page's own or is too long, and a value that isn't text or is too long", async () => {
    expect((await keep("selfie:notes:p:branch:feature/a+b#c é", "[]")).status).toBe(200);
    expect((await keep("other", "1")).status).toBe(400);
    expect((await keep(`selfie:${"x".repeat(1_000)}`, "1")).status).toBe(400);
    expect((await keep("selfie:notes:", 1)).status).toBe(400);
    expect((await keep("selfie:notes:", "x".repeat(1_000_001))).status).toBe(400);
    expect((await session()).kept).toEqual({ "selfie:notes:p:branch:feature/a+b#c é": "[]" });
  });

  test("sends what pages keep only when it isn't at the version the page has", async () => {
    await keep("selfie:a", "1");
    const { version, kept } = await session();
    expect(kept).toEqual({ "selfie:a": "1" });
    expect(await session(version)).toMatchObject({ version, kept: null });
    await keep("selfie:a", "2");
    expect(await session(version)).toMatchObject({ kept: { "selfie:a": "2" } });
    expect((await get("/api/session?version=latest")).status).toBe(400);
  });

  test("refuses a value that would take what every page keeps past 5 MiB, as a browser does, and still forgets one", async () => {
    const value = "x".repeat(1_000_000);
    for (const at of [1, 2, 3, 4, 5]) expect((await keep(`selfie:${at}`, value)).status).toBe(200);
    const refused = await keep("selfie:6", value);
    expect(refused.status).toBe(413);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("storage-refused");
    expect(Object.keys((await session()).kept!)).toHaveLength(5);
    expect((await keep("selfie:1", null)).status).toBe(200);
    expect((await keep("selfie:6", value)).status).toBe(200);
  });
});

describe("two worktrees of one repository", () => {
  test("share a scope, so each page's notes are its own branch's, and a page sees both through the store", async () => {
    const other = path.join(h.scratch, "other-worktree");
    git(h.repo, "worktree", "add", "--quiet", "-b", "feature/other", other);
    const second = await openProject({ cwd: other, env: { SELFIE_HOME: h.home } });
    try {
      const pages = [
        { app: createLocalApp({ source: localReviewSource(project), port: () => PORT, clientDir }), branch: "main" },
        { app: createLocalApp({ source: localReviewSource(second), port: () => PORT, clientDir }), branch: "feature/other" },
      ];
      const asked = async (app: (typeof pages)[number]["app"], url: string, init: RequestInit = {}) => (await app.request(url, { ...init, headers: { host: HOST, ...init.headers } })).json() as Promise<any>;
      const keys = await Promise.all(
        pages.map(async ({ app, branch }) => {
          const [{ scope }, stories] = await Promise.all([asked(app, "/api/session"), asked(app, "/api/stories")]);
          expect(stories.branch).toBe(branch);
          // As the page names it, from what its server says.
          const key = notesKey(scope, { branch: stories.branch, gitSha: stories.head });
          await asked(app, `/api/kept/${encodeURIComponent(key)}`, { method: "PUT", headers: PAGE_HEADERS, body: JSON.stringify({ value: `[on ${branch}]` }) });
          return key;
        }),
      );
      const scope = path.basename(project.directory);
      expect(keys).toEqual([`selfie:notes:${scope}:branch:main`, `selfie:notes:${scope}:branch:feature/other`]);
      for (const { app } of pages) expect((await asked(app, "/api/session")).kept).toEqual({ [keys[0]!]: "[on main]", [keys[1]!]: "[on feature/other]" });
    } finally {
      second.close();
    }
  });
});

describe("the store", () => {
  test("reads as nothing kept before anything is", async () => {
    expect(await store().read()).toEqual({ version: 0, values: {} });
    expect(await store().readSince(0)).toEqual({ version: 0, values: null });
  });

  test("loses no key to several servers writing at once, round after round", async () => {
    const servers = [store(), store(), store(), store()];
    for (let round = 0; round < 10; round++) {
      await Promise.all(servers.map((server, at) => server.change(`selfie:${round}-${at}`, () => String(round))));
    }
    expect(Object.keys((await store().read()).values)).toHaveLength(40);
  });

  test("loses no key to processes writing at once", async () => {
    const module = pathToFileURL(path.join(import.meta.dirname, "../src/kept.ts")).href;
    const writer = (name: string) =>
      promisify(execFile)(process.execPath, [
        "--input-type=module",
        "--disable-warning=ExperimentalWarning",
        "-e",
        `const { keptIn } = await import(${JSON.stringify(module)});
         const kept = keptIn(${JSON.stringify(directory())});
         for (let round = 0; round < 20; round++) await Promise.all([0, 1].map((at) => kept.change("selfie:${name}-" + round + "-" + at, () => "1")));`,
      ]);
    await Promise.all(["a", "b", "c"].map(writer));
    expect(Object.keys((await store().read()).values)).toHaveLength(120);
  });

  test("ends a key with one of two writes of it at once, whole, and loses neither writer's other key", async () => {
    const [one, two] = ["a".repeat(100_000), "b".repeat(100_000)];
    for (let round = 0; round < 10; round++) {
      await Promise.all([
        store().change("selfie:same", () => one).then(() => store().change(`selfie:one-${round}`, () => "1")),
        store().change("selfie:same", () => two).then(() => store().change(`selfie:two-${round}`, () => "1")),
      ]);
      const { values } = await store().read();
      expect([one, two]).toContain(values["selfie:same"]);
      expect(Object.keys(values)).toHaveLength(1 + 2 * (round + 1));
    }
  });

  test("reads the newest version whole when the one it listed is removed before it's opened", async () => {
    await store().change("selfie:a", () => "1");
    // Two writes, and their sweep of version 1, land between listing the versions and opening the newest.
    const { readFile: real } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.readFile).mockImplementationOnce(async (...args) => {
      await store().change("selfie:a", () => "2");
      await store().change("selfie:a", () => "3");
      return real(...args);
    });
    expect(await store().read()).toEqual({ version: 3, values: { "selfie:a": "3" } });
    expect(await versions()).toEqual(["2.json", "3.json"]);
  });

  test("keeps a write that stalled after its read while newer versions were written and the one after its read swept", async () => {
    await store().change("selfie:a", () => "1");
    const { readFile: real } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.readFile).mockImplementationOnce(async (...args) => {
      const read = await real(...args);
      for (const at of [2, 3, 4]) await store().change(`selfie:${at}`, () => "1");
      return read;
    });
    await store().change("selfie:stalled", () => "1");
    expect(Object.keys((await store().read()).values).sort()).toEqual(["selfie:2", "selfie:3", "selfie:4", "selfie:a", "selfie:stalled"]);
  });

  test("never writes over a later write of the same key made between its link and its check", async () => {
    const { link: real } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.link).mockImplementationOnce(async (...args) => {
      await real(...args);
      await store().change("selfie:same", () => "later");
    });
    await store().change("selfie:same", () => "earlier");
    expect(await store().read()).toEqual({ version: 2, values: { "selfie:same": "later" } });
  });

  test("keeps the two newest versions, and sweeps a temporary file left by a server that died", async () => {
    for (const at of [1, 2, 3, 4]) await store().change("selfie:a", () => String(at));
    expect(await versions()).toEqual(["3.json", "4.json"]);
    await writeFile(path.join(directory(), "died.tmp"), "{");
    const died = new Date(Date.now() - 60 * 60 * 1000);
    await utimes(path.join(directory(), "died.tmp"), died, died);
    await writeFile(path.join(directory(), "writing.tmp"), "{");
    await store().change("selfie:a", () => "5");
    expect((await readdir(directory())).sort()).toEqual(["4.json", "5.json", "writing.tmp"]);
  });

  test("skips a version that isn't an object of text to the one before, and writes past it", async () => {
    await store().change("selfie:a", () => "1");
    await writeFile(path.join(directory(), "2.json"), '{"selfie:a":');
    expect(await store().read()).toEqual({ version: 2, values: { "selfie:a": "1" } });
    await store().change("selfie:b", () => "2");
    expect(await store().read()).toEqual({ version: 3, values: { "selfie:a": "1", "selfie:b": "2" } });
  });
});

describe("what a worktree's pages kept before the store", () => {
  const note = (text: string, id: number) => ({ id, story: "button--primary", batchId: "b1", imageHash: "h1", renderedHash: "h1", removed: false, box: null, text, at: 10 });
  const mainNotes = () => `selfie:notes:${path.basename(project.directory)}:branch:main`;

  test("of two worktrees on one branch, moves every note of both into the store, and deletes both files", async () => {
    const other = path.join(h.scratch, "other-worktree");
    git(h.repo, "worktree", "add", "--quiet", "--force", other, "main");
    const second = await openProject({ cwd: other, env: { SELFIE_HOME: h.home } });
    try {
      const files = [project, second].map((each) => oldKeptFile(each.directory, each.repo.root));
      await mkdir(path.dirname(files[0]!), { recursive: true });
      await writeFile(files[0]!, JSON.stringify({ "selfie:notes:": JSON.stringify([note("From the first.", 1)]) }));
      await writeFile(files[1]!, JSON.stringify({ "selfie:notes:": JSON.stringify([note("From the second.", 1)]) }));
      await Promise.all([moveOldKept(project), moveOldKept(second)]);
      expect(JSON.parse((await store().read()).values[mainNotes()]!)).toEqual(expect.arrayContaining([note("From the first.", expect.any(Number)), note("From the second.", expect.any(Number))]));
      expect(JSON.parse((await store().read()).values[mainNotes()]!)).toHaveLength(2);
      await expect(readdir(path.join(project.directory, "kept"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      second.close();
    }
  });

  test("moves into the store, its notes under the worktree's branch, keeps in the file a key the store holds another value of, and is deleted once that's gone", async () => {
    const file = oldKeptFile(project.directory, project.repo.root);
    await mkdir(`${file}.lock`, { recursive: true });
    await writeFile(file, JSON.stringify({ "selfie:notes:": JSON.stringify([note("Moved.", 1)]), "selfie:notes-open": "1", "selfie:accepted-deltas:b": '["k"]' }));
    await store().change("selfie:accepted-deltas:b", () => '["j"]');
    await expect(moveOldKept(project)).rejects.toThrow("selfie:accepted-deltas:b");
    expect((await store().read()).values).toEqual({ [mainNotes()]: JSON.stringify([note("Moved.", 1)]), "selfie:notes-open": "1", "selfie:accepted-deltas:b": '["j"]' });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ "selfie:accepted-deltas:b": '["k"]' });

    await store().change("selfie:accepted-deltas:b", () => null);
    await moveOldKept(project);
    expect((await store().read()).values["selfie:accepted-deltas:b"]).toBe('["k"]');
    await expect(readdir(path.join(project.directory, "kept"))).rejects.toMatchObject({ code: "ENOENT" });
    await moveOldKept(project);
  });
});
