// The real worker as a process of its own, finding a stand-in for playwright-core the way it finds
// the real one in the container: in `node_modules` beside a copy of its source.
import { type ChildProcess, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { DEFAULT_RECIPE, type WorkerEvent, type WorkerJob } from "../src/worker/protocol.ts";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));

// `FAKE_LAUNCHES` says how each launch goes, in order: `crashes` gives a browser that disconnects as
// the worker closes its first context, which is the worker's check of the first browser, `fails`
// rejects, and `hangs` gives one whose contexts after that check never open. A launch past the list
// gives a browser that refuses a context at once. Like Playwright, launching makes SIGTERM close
// every browser and leave the process running.
const FAKE_PLAYWRIGHT = `
const script = process.env.FAKE_LAUNCHES.split(",");
const closers = new Set();
let launches = 0;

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
          const done = async () => {};
          const closeCheck = async () => {
            if (how === "crashes") close();
          };
          return {
            clock: { setFixedTime: done },
            addInitScript: done,
            route: done,
            routeWebSocket: done,
            newPage: done,
            close: closeCheck,
          };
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

/** Runs the worker over three stories, one at a time, and returns what it said and how it exited. */
function work(
  launches: string,
  onEvent: (event: WorkerEvent, worker: ChildProcess) => void = () => {},
): Promise<{ events: WorkerEvent[]; code: number | null }> {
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
  };
  const worker = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", path.join(root, "src", "worker", "worker.ts")],
    { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, FAKE_LAUNCHES: launches } },
  );
  const events: WorkerEvent[] = [];
  createInterface({ input: worker.stdout! }).on("line", (line) => {
    const event = JSON.parse(line) as WorkerEvent;
    events.push(event);
    onEvent(event, worker);
  });
  worker.stdin!.end(JSON.stringify(job));
  return new Promise((resolve) => worker.once("close", (code) => resolve({ events, code })));
}

const storyMessages = (events: WorkerEvent[]) =>
  events.flatMap((event) => (event.type === "story" ? [event.result.errors.map((error) => error.message).join()] : []));

test("a relaunch that fails costs the story waiting on it, and the next story launches again", async () => {
  const { events, code } = await work("crashes,fails");
  expect(storyMessages(events)).toEqual(["launch 2 failed", "launch 3 opens no context", "launch 3 opens no context"]);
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
