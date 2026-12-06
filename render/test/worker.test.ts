// The real worker as a process of its own, finding a stand-in for playwright-core the way it finds
// the real one in the container: in `node_modules` beside a copy of its source.
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { DEFAULT_RECIPE, type WorkerEvent, type WorkerJob } from "../src/worker/protocol.ts";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));

// `FAKE_LAUNCHES` says how each launch goes, in order: `crashes` gives a browser that disconnects as
// the worker closes its first context, which is the worker's check of the first browser, `fails`
// rejects, `hangs` gives one whose contexts after that check never open, `late` gives one whose
// contexts after that check each open only when the next is asked for, and write to `FAKE_LOG` what
// is done with them, and `resizes` gives one whose pages after that check declare Storybook's
// `mobile1` viewport, and whose contexts take 200 ms to close. A launch past the list gives a
// browser that refuses a context at once. Like Playwright, launching makes SIGTERM close every
// browser and leave the process running.
const FAKE_PLAYWRIGHT = `
import { appendFileSync } from "node:fs";

const script = process.env.FAKE_LAUNCHES.split(",");
const log = (line) => appendFileSync(process.env.FAKE_LOG, line + "\\n");
const closers = new Set();
let launches = 0;
let lateContexts = 0;
let openLate = () => {};

const done = async () => {};
const fakeContext = (newPage, close) => ({
  clock: { setFixedTime: done },
  addInitScript: done,
  route: done,
  routeWebSocket: done,
  newPage,
  close,
});

export const chromium = {
  async launch() {
    if (launches === 0) process.on("SIGTERM", () => closers.forEach((close) => close()));
    launches += 1;
    const name = "launch " + launches;
    const how = script[launches - 1];
    if (how === "fails") throw new Error(name + " failed");
    let close;
    const closed = new Promise((resolve) => (close = resolve));
    closers.add(close);
    let connected = true;
    closed.then(() => (connected = false));
    let checked = launches > 1;
    return {
      version: () => "fake",
      isConnected: () => connected,
      newContext: async () => {
        if (!checked) {
          checked = true;
          return fakeContext(done, async () => {
            if (how === "crashes") close();
          });
        }
        if (how === "late") {
          const context = "context " + ++lateContexts;
          openLate();
          await new Promise((resolve) => (openLate = resolve));
          log(context + " opens");
          return fakeContext(
            async () => {
              log(context + " opens a page");
              throw new Error(context + " has no pages");
            },
            async () => log(context + " closes"),
          );
        }
        if (how === "resizes") {
          const page = {
            setDefaultTimeout() {},
            on() {},
            removeAllListeners() {},
            goto: done,
            waitForFunction: async () => ({ jsonValue: async () => ({ global: "mobile1", parameter: null }) }),
          };
          return fakeContext(async () => page, () => new Promise((resolve) => setTimeout(resolve, 200)));
        }
        if (how === "hangs") await closed;
        throw new Error(connected ? name + " opens no context" : name + " has been closed");
      },
      close: async () => close(),
    };
  },
};
`;

let root: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "selfie-worker-test-"));
  const fake = path.join(root, "node_modules", "playwright-core");
  await mkdir(fake, { recursive: true });
  await Promise.all([
    cp(path.join(PACKAGE, "src", "worker"), path.join(root, "src", "worker"), { recursive: true }),
    cp(path.join(PACKAGE, "package.json"), path.join(root, "package.json")),
    writeFile(path.join(fake, "package.json"), JSON.stringify({ version: "0.0.0", type: "module", main: "index.js" })),
    writeFile(path.join(fake, "index.js"), FAKE_PLAYWRIGHT),
  ]);
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * Runs the worker over three stories, one at a time, unless `overrides` says otherwise, and returns
 * what it said, how it exited, and the fake's log.
 */
async function work(
  launches: string,
  onEvent: (event: WorkerEvent, worker: ChildProcess) => void = () => {},
  overrides: Partial<WorkerJob> = {},
): Promise<{ events: WorkerEvent[]; code: number | null; log: string[] }> {
  const log = path.join(root, `${randomUUID()}.log`);
  await writeFile(log, "");
  const job: WorkerJob = {
    buildDir: root,
    outDir: root,
    stories: ["a", "b", "c"].map((id) => ({ id, file: `${id}.png` })),
    launchArgs: [],
    viewport: { width: 1200, height: 900 },
    scale: 1,
    recipe: DEFAULT_RECIPE,
    settleMs: 0,
    initScript: null,
    concurrency: 1,
    storyTimeoutMs: 60_000,
    runTimeoutMs: 60_000,
    ...overrides,
  };
  const worker = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", path.join(root, "src", "worker", "worker.ts")],
    { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, FAKE_LAUNCHES: launches, FAKE_LOG: log } },
  );
  const events: WorkerEvent[] = [];
  createInterface({ input: worker.stdout! }).on("line", (line) => {
    const event = JSON.parse(line) as WorkerEvent;
    events.push(event);
    onEvent(event, worker);
  });
  worker.stdin!.end(JSON.stringify(job));
  const code = await new Promise<number | null>((resolve) => worker.once("close", resolve));
  return { events, code, log: (await readFile(log, "utf8")).split("\n").filter(Boolean) };
}

const storyMessages = (events: WorkerEvent[]) =>
  events.flatMap((event) => (event.type === "story" ? [event.result.errors.map((error) => error.message).join()] : []));

test("a relaunch that fails costs the story waiting on it, and the next story launches again", async () => {
  const { events, code } = await work("crashes,fails");
  expect(storyMessages(events)).toEqual(["launch 2 failed", "launch 3 opens no context", "launch 3 opens no context"]);
  expect(events.at(-1)).toEqual({ type: "done" });
  expect(code).toBe(0);
});

test("a context that opens after its story timed out is closed, and opens no page", async () => {
  const { events, log } = await work("late", undefined, { storyTimeoutMs: 100 });
  expect(storyMessages(events)).toEqual(Array(3).fill("story did not finish within 100ms"));
  // The third story's context is never asked to open, since no fourth story asks for one.
  expect(log).toEqual(["context 1 opens", "context 1 closes", "context 2 opens", "context 2 closes"]);
});

test("a story that times out as it reopens at its declared size still reports the timeout", async () => {
  const { events } = await work("resizes", undefined, { stories: [{ id: "a", file: "a.png" }], storyTimeoutMs: 100 });
  expect(storyMessages(events)).toEqual(["story did not finish within 100ms"]);
});

test("a worker whose output isn't being read writes all of it before it exits", async () => {
  const stories = Array.from({ length: 2000 }, (_, i) => ({ id: `s${i}`, file: `s${i}.png` }));
  const { events, code } = await work(
    "crashes",
    (event, worker) => {
      // Long enough for the worker to fail every story, which is more than a pipe holds.
      if (event.type !== "ready") return;
      worker.stdout!.pause();
      setTimeout(() => worker.stdout!.resume(), 1000);
    },
    { stories },
  );
  expect(events.filter((event) => event.type === "story")).toHaveLength(2000);
  expect(events.at(-1)).toEqual({ type: "done" });
  expect(code).toBe(0);
});

test("SIGTERM ends the worker, which renders no further story", async () => {
  const { events, code } = await work("hangs", (event, worker) => {
    if (event.type === "started") worker.kill("SIGTERM");
  });
  expect(storyMessages(events)).toEqual([]);
  expect(code).toBe(143);
});
