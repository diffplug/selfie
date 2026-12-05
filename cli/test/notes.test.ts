// Notes, through the review routes and `selfie notes`, on a real store and real Git.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { REQUEST_HEADER_VALUE } from "selfie-ui/app";
import { createLocalApp } from "selfie-ui/local";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import { awaitFeedback, textForAgent, WAITER_STALE_MS, withBoxDrawn } from "../src/notes.ts";
import { openProject, type Project } from "../src/project.ts";
import { localReviewSource } from "../src/ui.ts";
import { createHarness, decodeImage, git, GREEN, type Harness } from "./support.ts";

const PORT = 4173;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

let h: Harness;
let project: Project;
let app: ReturnType<typeof createLocalApp>;
let batchId: string;
let imageHash: string;

const appFor = (forProject: Project) => createLocalApp({ source: localReviewSource(forProject), port: () => PORT, clientDir: h.scratch });

function send(onApp: typeof app, method: string, url: string, body?: unknown) {
  return onApp.request(url, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", "x-selfie-request": REQUEST_HEADER_VALUE },
  });
}

const feedback = async (onApp = app) => (await (await onApp.request("/api/feedback", { headers: { host: HOST } })).json()) as any;
const writeNote = (overrides: Record<string, unknown> = {}, onApp = app) =>
  send(onApp, "POST", "/api/notes", { story: "a", batchId, imageHash, box: null, text: "Too quiet", ...overrides });

beforeEach(async () => {
  h = await createHarness();
  project = await openProject({ cwd: h.repo, env: { SELFIE_HOME: h.home } });
  app = appFor(project);
  h.stories = [{ id: "a" }];
  ({ batchId } = (await h.cli("review")).json);
  const view = (await (await app.request(`/api/batches/${batchId}`, { headers: { host: HOST } })).json()) as any;
  imageHash = view.rows[0].imageHash;
});
afterEach(async () => {
  project.close();
  await h.destroy();
});

describe("writing a note", () => {
  test("is by whoever Git says you are, and when", async () => {
    const before = Date.now();
    const response = await writeNote({ box: { x: 1, y: 2, width: 3, height: 4 } });
    expect(response.status).toBe(200);
    const { folder, notes } = (await response.json()) as any;
    expect(folder).toBe(path.basename(h.repo));
    expect(notes).toMatchObject([
      {
        story: "a",
        batchId,
        imageHash,
        box: { x: 1, y: 2, width: 3, height: 4 },
        text: "Too quiet",
        author: git(h.repo, "config", "user.email").trim(),
      },
    ]);
    expect(notes[0].at).toBeGreaterThanOrEqual(before);
  });

  test("can be on a whole image, or on a story with no image", async () => {
    await writeNote();
    await writeNote({ imageHash: null });
    expect((await feedback()).notes).toMatchObject([{ imageHash, box: null }, { imageHash: null, box: null }]);
  });

  test.each([
    ["no text", { text: "   " }],
    ["no story", { story: "" }],
    ["a bad image hash", { imageHash: "nope" }],
    ["a box with no area", { box: { x: 0, y: 0, width: 0, height: 4 } }],
    ["a box off the image's corner", { box: { x: -1, y: 0, width: 2, height: 4 } }],
    ["a fractional box", { box: { x: 0.5, y: 0, width: 2, height: 4 } }],
    ["too much text", { text: "x".repeat(10_001) }],
  ])("refuses %s", async (_, overrides) => {
    expect((await writeNote(overrides)).status).toBe(400);
    expect((await feedback()).notes).toEqual([]);
  });

  test("refuses a batch that isn't in the store", async () => {
    expect((await writeNote({ batchId: "00000000-0000-4000-8000-000000000000" })).status).toBe(404);
  });

  test("a change from another site is refused, like any other", async () => {
    const response = await app.request("/api/notes", {
      method: "POST",
      body: JSON.stringify({ story: "a", batchId, imageHash, box: null, text: "Hi" }),
      headers: { host: HOST, origin: "https://evil.example", "content-type": "application/json", "x-selfie-request": REQUEST_HEADER_VALUE },
    });
    expect(response.status).toBe(403);
    expect((await feedback()).notes).toEqual([]);
  });

  test("can be deleted, whether or not it's been handed over", async () => {
    await writeNote({ text: "Kept" });
    await writeNote({ text: "Copied, then deleted" });
    await send(app, "POST", "/api/notes/send", { via: "copy" });
    const [, { id }] = (await feedback()).notes;
    expect(((await (await send(app, "DELETE", `/api/notes/${id}`)).json()) as any).notes.map(({ text }: any) => text)).toEqual(["Kept"]);
    expect((await send(app, "DELETE", `/api/notes/${id}`)).status).toBe(404);
  });

  test("refuses to delete what isn't a note", async () => {
    expect((await send(app, "DELETE", "/api/notes/nope")).status).toBe(400);
  });
});

describe("copying for an agent", () => {
  test("answers with the text to paste, which says what to do", async () => {
    await writeNote({ box: { x: 1, y: 2, width: 3, height: 4 } });
    const response = await send(app, "POST", "/api/notes/send", { via: "copy" });
    const { feedback: view, text } = (await response.json()) as any;
    expect(text).toContain(`Note ${view.notes[0].id}, on a, in the box 3×4 at 1, 2:\nToo quiet`);
    expect(text).toContain("`selfie notes`");
    expect(text).toContain("`selfie render`");
    expect(text).not.toContain("selfie reply");
    expect(text).toContain(path.basename(h.repo));
  });

  test("includes what was copied before, so copying again loses nothing", async () => {
    await writeNote({ text: "First" });
    await send(app, "POST", "/api/notes/send", { via: "copy" });
    await writeNote({ text: "Second" });
    const { text } = (await (await send(app, "POST", "/api/notes/send", { via: "copy" })).json()) as any;
    expect(text).toContain("First");
    expect(text).toContain("Second");
  });

  test("names no path, since a response never does", async () => {
    await writeNote();
    const { text } = (await (await send(app, "POST", "/api/notes/send", { via: "copy" })).json()) as any;
    expect(text).not.toContain(h.repo);
    expect(text).not.toContain(h.home);
  });

  test("says one note, not one notes", () => {
    const one = { id: 1, story: "a", batchId, imageHash: null, box: null, text: "Hi", author: "", at: 0 } as const;
    expect(textForAgent([one], "repo")).toContain("as 1 note.");
    expect(textForAgent([one, { ...one, id: 2 }], "repo")).toContain("as 2 notes.");
  });
});

describe("selfie notes", () => {
  test("prints every note still to act on, handed over or not", async () => {
    await writeNote({ text: "Copied one" });
    await send(app, "POST", "/api/notes/send", { via: "copy" });
    await writeNote({ text: "Not copied yet" });
    const { json, code } = await h.cli("notes");
    expect(code).toBe(0);
    expect(json.notes.map(({ text }: any) => text)).toEqual(["Copied one", "Not copied yet"]);
    expect(json.folder).toBe(project.repo.root);
  });

  test("with a picture of the note's box drawn on its image", async () => {
    await writeNote({ box: { x: 3, y: 3, width: 2, height: 2 } });
    const { json } = await h.cli("notes");
    const picture = await decodeImage(await readFile(json.notes[0].image));
    const original = await project.store.getPixels(imageHash);
    expect(picture.width).toBe(original!.width);
    expect([...picture.pixels.subarray(((3 - 1) * picture.width + 3) * 3, ((3 - 1) * picture.width + 3) * 3 + 3)]).toEqual([191, 0, 255]);
    // What the note is about stays uncovered.
    const inside = (3 * picture.width + 3) * 3;
    expect([...picture.pixels.subarray(inside, inside + 3)]).toEqual([...original!.pixels.subarray(inside, inside + 3)]);
  });

  test("has no picture for a note on no image", async () => {
    await writeNote({ imageHash: null });
    expect((await h.cli("notes")).json.notes[0].image).toBeNull();
  });

  test("takes no arguments", async () => {
    expect((await h.cli("notes", "extra")).code).toBe(2);
    expect((await h.cli("notes", "--all")).code).toBe(2);
  });
});

describe("what's still to act on", () => {
  const pending = async () => (await h.cli("notes")).json.notes.map(({ text }: any) => text);

  test("a note is done once a batch rendered after it has another image for its story", async () => {
    await writeNote({ text: "Make it green" });
    h.stories = [{ id: "a", color: GREEN }];
    await h.cli("render");
    expect(await pending()).toEqual([]);
    // Still there, for comparing with what it was on.
    expect((await feedback()).notes).toHaveLength(1);
  });

  test("a batch after it with the same image leaves it to act on", async () => {
    await writeNote({ text: "Make it green" });
    await h.cli("render");
    expect(await pending()).toEqual(["Make it green"]);
  });

  test("a batch after it that didn't render its story says nothing about it", async () => {
    h.stories = [{ id: "a" }, { id: "b" }];
    await h.cli("render");
    await writeNote({ text: "On a" });
    h.stories = [{ id: "a", color: GREEN }, { id: "b" }];
    await h.cli("render", "--story", "b");
    expect(await pending()).toEqual(["On a"]);
  });

  test("a batch from before the note says nothing about it, whatever its image", async () => {
    // Written on no image, where the newest batch has one, but that batch was rendered first.
    await writeNote({ text: "Before", imageHash: null });
    expect(await pending()).toEqual(["Before"]);
  });

  test("is what the text to paste has", async () => {
    await writeNote({ text: "Old" });
    h.stories = [{ id: "a", color: GREEN }];
    const { batchId: newer } = (await h.cli("render")).json;
    const view = (await (await app.request(`/api/batches/${newer}`, { headers: { host: HOST } })).json()) as any;
    await writeNote({ text: "New", batchId: newer, imageHash: view.rows[0].imageHash });
    const { text } = (await (await send(app, "POST", "/api/notes/send", { via: "copy" })).json()) as any;
    expect(text).toContain("New");
    expect(text).not.toContain("Old");
  });
});

describe("a session is a folder", () => {
  test("two worktrees of one repository share a store, and never each other's notes", async () => {
    const other = path.join(h.scratch, "other-worktree");
    execFileSync("git", ["worktree", "add", "-q", "-b", "other", other], { cwd: h.repo });
    const otherProject = await openProject({ cwd: other, env: { SELFIE_HOME: h.home } });
    try {
      expect(otherProject.directory).toBe(project.directory);
      const otherApp = appFor(otherProject);
      await writeNote({ text: "From here" });
      await writeNote({ text: "From there" }, otherApp);
      const said = async (onApp: typeof app) => (await feedback(onApp)).notes.map(({ text }: any) => text);
      expect(await said(app)).toEqual(["From here"]);
      expect(await said(otherApp)).toEqual(["From there"]);

      // Nor can one touch the other's.
      const [{ id }] = (await feedback()).notes;
      expect((await send(otherApp, "DELETE", `/api/notes/${id}`)).status).toBe(404);
      expect(((await (await send(otherApp, "POST", "/api/notes/send", { via: "copy" })).json()) as any).text).not.toContain("From here");
    } finally {
      otherProject.close();
    }
  });

  test("a subfolder is the same session as its worktree", async () => {
    const subfolder = path.join(h.repo, "packages", "app");
    await mkdir(subfolder, { recursive: true });
    const inside = await openProject({ cwd: subfolder, env: { SELFIE_HOME: h.home } });
    try {
      await writeNote();
      expect((await feedback(appFor(inside))).notes).toHaveLength(1);
    } finally {
      inside.close();
    }
  });
});

describe("waiting for feedback", () => {
  const waiting = () => feedback().then(({ agentWaiting }) => agentWaiting);
  const untilWaiting = () => vi.waitFor(async () => expect(await waiting()).toBe(true), { timeout: 5_000 });
  const sendTo = (via: string) => send(app, "POST", "/api/notes/send", { via });

  test("nobody is waiting until an agent says so", async () => {
    expect(await waiting()).toBe(false);
  });

  test("the UI says an agent is waiting, and sending to it ends the wait with every note to act on", async () => {
    await writeNote({ text: "Already here" });
    const wait = h.cli("agent-await-feedback");
    await untilWaiting();
    await writeNote({ text: "Written while it waited" });
    expect((await sendTo("agent")).status).toBe(200);
    const { code, json } = await wait;
    expect(code).toBe(0);
    expect(json.outcome).toBe("notes");
    expect(json.notes.map(({ text }: any) => text)).toEqual(["Already here", "Written while it waited"]);
    expect(await waiting()).toBe(false);
  });

  test("the next agent to wait gets what's still to act on again, once it's handed over", async () => {
    await writeNote({ text: "First" });
    const first = h.cli("agent-await-feedback");
    await untilWaiting();
    await sendTo("agent");
    await first;

    const second = h.cli("agent-await-feedback");
    await untilWaiting();
    await sendTo("agent");
    expect((await second).json.notes.map(({ text }: any) => text)).toEqual(["First"]);
  });

  test("copying hands nothing to a waiting agent", async () => {
    await writeNote({ text: "Pasted" });
    const stop = new AbortController();
    const wait = awaitFeedback(project, { timeoutMs: Infinity, signal: stop.signal });
    await untilWaiting();
    await sendTo("copy");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    stop.abort();
    expect((await wait).outcome).toBe("stopped");
  });

  test("being handed the notes isn't carried over to the next agent", async () => {
    expect(await project.notes.beat("first")).toBe(true);
    expect(await project.notes.handOver()).toBe(true);
    expect(await project.notes.isHandedTo("first")).toBe(true);
    await project.notes.stopWaiting("first");
    expect(await project.notes.beat("second")).toBe(true);
    expect(await project.notes.isHandedTo("second")).toBe(false);
  });

  test("a timeout has its own exit code, and stops saying an agent is waiting", async () => {
    expect((await h.cli("agent-await-feedback", "--timeout", "0")).code).toBe(3);
    expect(await waiting()).toBe(false);
  });

  test("a second agent in one folder is refused, and the first keeps waiting", async () => {
    const stop = new AbortController();
    const first = awaitFeedback(project, { timeoutMs: Infinity, signal: stop.signal });
    await untilWaiting();
    const refused = await h.cli("agent-await-feedback", "--timeout", "0");
    expect(refused.code).toBe(2);
    expect(refused.json.error.code).toBe("already-waiting");
    expect(await waiting()).toBe(true);
    stop.abort();
    expect((await first).outcome).toBe("stopped");
    expect(await waiting()).toBe(false);
  });

  test("an agent that died stops counting, and another can take over", async () => {
    expect(await project.notes.beat("dead")).toBe(true);
    expect(await waiting()).toBe(true);
    expect(await project.notes.beat("alive")).toBe(false);
    const raw = new DatabaseSync(path.join(project.directory, "store.db"));
    raw.prepare("UPDATE note_waiters SET heartbeat_at = ?").run(Date.now() - WAITER_STALE_MS - 1);
    raw.close();
    expect(await waiting()).toBe(false);
    expect(await project.notes.beat("alive")).toBe(true);
  });

  test("sending to an agent that's gone is refused", async () => {
    await writeNote();
    const response = await sendTo("agent");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "no-agent-waiting" } });
    expect(await project.notes.handOver()).toBe(false);
  });

  test("refuses a way of sending it doesn't know", async () => {
    expect((await sendTo("carrier-pigeon")).status).toBe(400);
  });

  test("an agent in another worktree waits for its own folder's notes", async () => {
    const other = path.join(h.scratch, "another");
    execFileSync("git", ["worktree", "add", "-q", "-b", "another", other], { cwd: h.repo });
    const otherProject = await openProject({ cwd: other, env: { SELFIE_HOME: h.home } });
    try {
      expect(await otherProject.notes.beat("there")).toBe(true);
      expect(await waiting()).toBe(false);
      expect((await sendTo("agent")).status).toBe(409);
      expect(await otherProject.notes.isHandedTo("there")).toBe(false);
    } finally {
      otherProject.close();
    }
  });

  test("a signal has its own exit code, so asking again on 3 can be stopped", async () => {
    const stop = new AbortController();
    let stdout = "";
    const running = runCli(["agent-await-feedback"], { cwd: h.repo, env: { SELFIE_HOME: h.home }, stdout: (text) => void (stdout += text), stderr: () => undefined, signal: stop.signal });
    await untilWaiting();
    stop.abort();
    expect(await running).toBe(130);
    expect(JSON.parse(stdout)).toMatchObject({ outcome: "stopped", notes: [] });
  });

  test("refuses a timeout that isn't a number", async () => {
    expect((await h.cli("agent-await-feedback", "--timeout", "soon")).code).toBe(2);
  });
});

describe("the newest batch from a folder", () => {
  test("is what was last recorded or reviewed there, and not a batch someone named", async () => {
    expect((await feedback()).latestBatchId).toBe(batchId);
    h.stories = [{ id: "a", color: GREEN }];
    const newer = (await h.cli("render")).json.batchId;
    expect((await feedback()).latestBatchId).toBe(newer);
    await h.cli("review", batchId);
    expect((await feedback()).latestBatchId).toBe(newer);
  });

  test("is remembered as soon as it's recorded, even if the review after that fails", async () => {
    h.stories = [{ id: "a", color: GREEN }];
    const { code } = await h.cli("review", "--baseline", "0".repeat(40));
    expect(code).toBe(2);
    expect((await feedback()).latestBatchId).not.toBe(batchId);
  });

  test("is each folder's own", async () => {
    const other = path.join(h.scratch, "elsewhere");
    execFileSync("git", ["worktree", "add", "-q", "-b", "elsewhere", other], { cwd: h.repo });
    const otherProject = await openProject({ cwd: other, env: { SELFIE_HOME: h.home } });
    try {
      expect((await feedback(appFor(otherProject))).latestBatchId).toBeNull();
    } finally {
      otherProject.close();
    }
  });
});

test("a picture is made once, however many times it's asked for", async () => {
  await writeNote({ box: { x: 3, y: 3, width: 2, height: 2 } });
  const first = (await h.cli("notes")).json.notes[0].image;
  const { mtimeMs } = await stat(first);
  const second = (await h.cli("notes")).json.notes[0].image;
  expect(second).toBe(first);
  expect((await stat(second)).mtimeMs).toBe(mtimeMs);
});

test("withBoxDrawn clips at the image's edges, and leaves its input alone", () => {
  const image = { width: 4, height: 4, pixels: new Uint8Array(4 * 4 * 3).fill(255) };
  const drawn = withBoxDrawn(image, { x: 0, y: 0, width: 2, height: 2 });
  expect(drawn.pixels.length).toBe(image.pixels.length);
  expect(image.pixels.every((value) => value === 255)).toBe(true);
  expect([...drawn.pixels.subarray(0, 3)]).toEqual([255, 255, 255]);
  expect([...drawn.pixels.subarray(2 * 3, 2 * 3 + 3)]).toEqual([191, 0, 255]);
});
