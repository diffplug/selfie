// What local pages keep past a restart of their server, shared by every server, and what a page is named for.
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { builtClient, createLocalApp } from "selfie-ui/local";
import { notesKey } from "selfie-ui/notes";
import { describe, expect, test } from "vitest";
import { keptIn } from "../src/kept.ts";
import { localStorageFile, oldKeptFile } from "../src/paths.ts";
import { openProject, type Project } from "../src/project.ts";
import { localReviewSource, moveOldKept } from "../src/ui.ts";
import { BLUE, commit, git, GREEN } from "./support.ts";
import { app, clientDir, get, h, HOST, PAGE_HEADERS, project, put, review, PORT } from "./ui-support.ts";

interface Session {
  latestBatchId: string | null;
  version: number;
  kept: Record<string, string> | null;
}
const session = async (version?: number) => (await (await get(version === undefined ? "/api/session" : `/api/session?version=${version}`)).json()) as Session;
const keep = (key: string, value: unknown) => put(`/api/kept/${encodeURIComponent(key)}`, JSON.stringify({ value }));
const database = () => localStorageFile(h.home);
const store = () => keptIn(database());
const values = async () => (await store().read()).values!;

/** What a page from this app is named for, as its document says. */
async function named(page: Pick<typeof app, "request"> = app) {
  const text = await (await page.request("/", { headers: { host: HOST } })).text();
  const meta = (name: string) => new RegExp(`<meta name="${name}" content="([^"]*)">`).exec(text)?.[1];
  return { scope: meta("selfie-scope"), folder: meta("selfie-folder") };
}

/**
 * Runs `body` with a second worktree of the repository, in the folder `other & $& worktree`, opened as a project: on a new
 * branch of that name, or with `existing`, on that branch, which may be checked out already.
 */
async function withSecondWorktree(branch: { readonly created: string } | { readonly existing: string }, body: (second: Project) => Promise<void>) {
  const other = path.join(h.scratch, "other & $& worktree");
  git(h.repo, "worktree", "add", "--quiet", ...("created" in branch ? ["-b", branch.created, other] : ["--force", other, branch.existing]));
  const second = await openProject({ cwd: other, env: { SELFIE_HOME: h.home } });
  try {
    await body(second);
  } finally {
    second.close();
  }
}

describe("a page's session", () => {
  test("is named in the page for its project's scope and its folder, before any read of the session", async () => {
    expect(await named()).toEqual({ scope: path.basename(project.directory), folder: path.basename(h.repo) });
  });

  test("names only the newest batch recorded on its branch, and what pages keep", async () => {
    expect(await session()).toEqual({ latestBatchId: null, version: 0, kept: {} });
    h.stories = [{ id: "a" }];
    const older = (await review()).json.batchId;
    await commit(h.repo, "newer on main");
    h.stories = [{ id: "a", color: GREEN }];
    const newest = (await review()).json.batchId;
    // Newer still, but on another branch.
    git(h.repo, "checkout", "--quiet", "-b", "feature/other");
    await commit(h.repo, "on the other branch");
    h.stories = [{ id: "a", color: BLUE }];
    const elsewhere = (await review()).json.batchId;
    git(h.repo, "checkout", "--quiet", "main");
    expect(new Set([older, newest, elsewhere]).size).toBe(3);
    expect((await keep("selfie:a", "1")).status).toBe(200);
    expect(await session()).toMatchObject({ latestBatchId: newest, kept: { "selfie:a": "1" } });
  });

  test("keeps a value until it's forgotten, and past a restart of the server", async () => {
    expect((await keep("selfie:notes:a", "[1]")).status).toBe(200);
    expect((await keep("selfie:notes-open", "1")).status).toBe(200);
    expect((await session()).kept).toEqual({ "selfie:notes:a": "[1]", "selfie:notes-open": "1" });
    expect((await keep("selfie:notes-open", null)).status).toBe(200);

    const restarted = createLocalApp({ source: localReviewSource(project), port: () => PORT, client: builtClient(clientDir) });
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
    await withSecondWorktree({ created: "feature/other" }, async (second) => {
      const pages = [
        { app: createLocalApp({ source: localReviewSource(project), port: () => PORT, client: builtClient(clientDir) }), branch: "main" },
        { app: createLocalApp({ source: localReviewSource(second), port: () => PORT, client: builtClient(clientDir) }), branch: "feature/other" },
      ];
      const asked = async (app: (typeof pages)[number]["app"], url: string, init: RequestInit = {}) => (await app.request(url, { ...init, headers: { host: HOST, ...init.headers } })).json() as Promise<any>;
      const keys = await Promise.all(
        pages.map(async ({ app, branch }) => {
          const [{ scope }, stories] = await Promise.all([named(app), asked(app, "/api/stories")]);
          expect(stories.branch).toBe(branch);
          // As the page names it, from the page its server serves.
          const key = notesKey(scope!, { branch: stories.branch, gitSha: stories.head });
          await asked(app, `/api/kept/${encodeURIComponent(key)}`, { method: "PUT", headers: PAGE_HEADERS, body: JSON.stringify({ value: `[on ${branch}]` }) });
          return key;
        }),
      );
      const scope = path.basename(project.directory);
      expect(await named(pages[1]!.app)).toEqual({ scope, folder: "other &amp; $&amp; worktree" });
      expect(keys).toEqual([`selfie:notes:${scope}:branch:main`, `selfie:notes:${scope}:branch:feature/other`]);
      for (const { app } of pages) expect((await asked(app, "/api/session")).kept).toEqual({ [keys[0]!]: "[on main]", [keys[1]!]: "[on feature/other]" });
    });
  });
});

describe("the store", () => {
  test("reads as nothing kept before anything is", async () => {
    expect(await store().read()).toEqual({ version: 0, values: {} });
    expect(await store().read(0)).toEqual({ version: 0, values: null });
  });

  test("writes nothing for a change that leaves the value as it was", async () => {
    await store().change("selfie:a", () => "1");
    await store().change("selfie:a", () => "1");
    await store().change("selfie:b", () => null);
    expect(await store().read()).toEqual({ version: 1, values: { "selfie:a": "1" } });
  });

  test.skipIf(process.platform === "win32")("is readable only by this person", async () => {
    await store().change("selfie:a", () => "1");
    expect((await stat(database())).mode & 0o777).toBe(0o600);
  });

  test("loses no key, and no change of a key they share, to processes writing at once", async () => {
    const module = pathToFileURL(path.join(import.meta.dirname, "../src/kept.ts")).href;
    const writer = (name: string) =>
      promisify(execFile)(process.execPath, [
        "--input-type=module",
        "--disable-warning=ExperimentalWarning",
        "-e",
        `const { keptIn } = await import(${JSON.stringify(module)});
         const kept = keptIn(${JSON.stringify(database())});
         for (let round = 0; round < 40; round++) {
           await kept.change("selfie:${name}-" + round, () => "1");
           await kept.change("selfie:count", (now) => String(Number(now ?? 0) + 1));
         }`,
      ]);
    await Promise.all(["a", "b", "c", "d"].map(writer));
    const { version, values } = await store().read();
    expect(Object.keys(values!)).toHaveLength(161);
    expect(values!["selfie:count"]).toBe("160");
    expect(version).toBe(320);
  });
});

describe("what a worktree's pages kept before the store", () => {
  const note = (text: string, id: number) => ({ id, story: "button--primary", batchId: "b1", imageHash: "h1", renderedHash: "h1", removed: false, box: null, text, at: 10 });
  const mainNotes = () => `selfie:notes:${path.basename(project.directory)}:branch:main`;

  test("of two worktrees on one branch, moves every note of both into the store, and deletes both files", async () => {
    await withSecondWorktree({ existing: "main" }, async (second) => {
      const files = [project, second].map((each) => oldKeptFile(each.directory, each.repo.root));
      await mkdir(path.dirname(files[0]!), { recursive: true });
      await writeFile(files[0]!, JSON.stringify({ "selfie:notes:": JSON.stringify([note("From the first.", 1)]) }));
      await writeFile(files[1]!, JSON.stringify({ "selfie:notes:": JSON.stringify([note("From the second.", 1)]) }));
      await Promise.all([moveOldKept(project), moveOldKept(second)]);
      expect(JSON.parse((await values())[mainNotes()]!)).toEqual(expect.arrayContaining([note("From the first.", expect.any(Number)), note("From the second.", expect.any(Number))]));
      expect(JSON.parse((await values())[mainNotes()]!)).toHaveLength(2);
      await expect(readdir(path.join(project.directory, "kept"))).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  test("moves into the store, its notes under the worktree's branch, keeps in the file a key the store holds another value of, and is deleted once that's gone", async () => {
    const file = oldKeptFile(project.directory, project.repo.root);
    await mkdir(`${file}.lock`, { recursive: true });
    await writeFile(file, JSON.stringify({ "selfie:notes:": JSON.stringify([note("Moved.", 1)]), "selfie:notes-open": "1", "selfie:accepted-deltas:b": '["k"]' }));
    await store().change("selfie:accepted-deltas:b", () => '["j"]');
    await expect(moveOldKept(project)).rejects.toThrow("selfie:accepted-deltas:b");
    expect(await values()).toEqual({ [mainNotes()]: JSON.stringify([note("Moved.", 1)]), "selfie:notes-open": "1", "selfie:accepted-deltas:b": '["j"]' });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ "selfie:accepted-deltas:b": '["k"]' });

    await store().change("selfie:accepted-deltas:b", () => null);
    await moveOldKept(project);
    expect((await values())["selfie:accepted-deltas:b"]).toBe('["k"]');
    await expect(readdir(path.join(project.directory, "kept"))).rejects.toMatchObject({ code: "ENOENT" });
    await moveOldKept(project);
  });

  test("refused partway, keeps in the file only what didn't move", async () => {
    const file = oldKeptFile(project.directory, project.repo.root);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ "selfie:notes:": JSON.stringify([note("Moved.", 1)]), "selfie:big": "x".repeat(2000) }));
    await store().change("selfie:filler", () => "x".repeat(5 * 1024 * 1024 - 1500));
    await expect(moveOldKept(project)).rejects.toMatchObject({ code: "storage-refused" });
    expect(JSON.parse((await values())[mainNotes()]!)).toEqual([note("Moved.", 1)]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ "selfie:big": "x".repeat(2000) });
  });
});
