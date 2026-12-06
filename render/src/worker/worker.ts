// Screenshots one built Storybook's stories, answering the browser's requests from the build
// directory. Runs the same way inside the container and natively. See protocol.ts for what
// it may depend on.
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { text } from "node:stream/consumers";
import { chromium, type Browser, type BrowserContext, type Page, type Request } from "playwright-core";
import {
  PLAYWRIGHT_VERSION,
  storyError,
  type StoryError,
  type Viewport,
  type WorkerEvent,
  type WorkerJob,
  type WorkerStory,
  type WorkerStoryResult,
} from "./protocol.ts";
import { listBuild, servedFile } from "./build.ts";
import { resolveViewport, type DeclaredViewport } from "./viewport.ts";

const LAUNCH_TIMEOUT_MS = 60_000;
const CLOSE_TIMEOUT_MS = 5_000;
const MAX_ERRORS_PER_SOURCE = 20;

/** Named as Playwright names its own, so one check finds either. */
class TimeoutError extends Error {
  override name = "TimeoutError";
}

/**
 * `written` runs once the kernel has the line and every one before it. Exiting must wait for that,
 * since a pipe takes writes asynchronously on macOS, and exiting drops what it hasn't taken yet.
 */
function emit(event: WorkerEvent, written?: () => void): void {
  process.stdout.write(`${JSON.stringify(event)}\n`, written);
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(message)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

async function prepareContext(
  browser: Browser,
  job: WorkerJob,
  files: ReadonlySet<string>,
  viewport: Viewport,
  record: (error: StoryError) => void,
): Promise<BrowserContext> {
  const { recipe } = job;
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: job.scale,
    locale: recipe.locale,
    timezoneId: recipe.timezoneId,
    colorScheme: recipe.colorScheme,
    reducedMotion: recipe.reducedMotion,
    forcedColors: recipe.forcedColors,
    serviceWorkers: recipe.serviceWorkers,
  });
  // Date only: timers still run, which is why a project may need its own freeze.
  if (recipe.fixedTime !== null) await context.clock.setFixedTime(new Date(recipe.fixedTime));
  await context.addInitScript(`window.${recipe.renderGlobal} = true;`);
  // Storybook logs a play function's failure and completes the render, when the build sets
  // `throwPlayFunctionExceptions: false`. Its channel is the one signal that isn't log text.
  // It must be subscribed before the preview starts, so this catches the channel on assignment.
  await context.addInitScript(() => {
    const failures: string[] = [];
    (window as unknown as { __SELFIE_PLAY_FAILURES__: string[] }).__SELFIE_PLAY_FAILURES__ = failures;
    type Channel = { on(event: string, listener: (error?: { message?: string }) => void): void };
    let channel: Channel | undefined;
    Object.defineProperty(globalThis, "__STORYBOOK_ADDONS_CHANNEL__", {
      configurable: true,
      get: () => channel,
      set: (next: Channel) => {
        if (next !== channel) {
          next.on("playFunctionThrewException", (error) => failures.push(String(error?.message)));
        }
        channel = next;
      },
    });
  });
  if (job.initScript !== null) await context.addInitScript({ content: job.initScript });
  // Every request is answered from the build's files, and any that leaves the origin is aborted. That
  // abort is only needed natively, since the container has no network. A request that can't be
  // answered is aborted, so it's reported rather than holding the network wait to its bound.
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    try {
      if (url.origin !== recipe.origin) return await route.abort();
      const file = servedFile(files, url.pathname);
      await (file === null
        ? route.fulfill({ status: 404 })
        : route.fulfill({ path: path.join(job.buildDir, file), headers: { "cache-control": "no-store" } }));
    } catch {
      // Which only fails if the context has closed, and then there's nothing left to answer.
      await route.abort().catch(() => {});
    }
  });
  // `route` never sees a WebSocket, and no server listens on the origin, so every one is closed
  // before it connects, with the code a page sees of a socket that never could.
  await context.routeWebSocket(/.*/, async (socket) => {
    record({ source: "request", message: `${socket.url()} WebSocket refused` });
    await socket.close({ code: 1006 });
  });
  return context;
}

/** A frame can go away at any moment, and then what it held isn't in the screenshot either. */
async function inEveryFrame(page: Page, work: () => void | Promise<void>): Promise<void> {
  await Promise.all(page.frames().map((frame) => frame.evaluate(work).catch(() => {})));
}

interface OpenedStory {
  page: Page;
  /**
   * Waits for no request to have been in flight for the recipe's quiet period, and at its bound
   * records what's still in flight and returns. Playwright's `networkidle` is the same thing with a
   * fixed 500 ms.
   */
  settleNetwork: () => Promise<void>;
}

/** A new page on a story, with everything that goes wrong on it reported from the start. */
async function openStory(
  context: BrowserContext,
  job: WorkerJob,
  story: WorkerStory,
  record: (error: StoryError) => void,
): Promise<OpenedStory> {
  const { recipe } = job;
  const page = await context.newPage();
  page.setDefaultTimeout(job.storyTimeoutMs);
  // Counted from the start, so the network wait knows of every request.
  const inFlight = new Set<Request>();
  let lastChange = Date.now();
  const ended = (request: Request) => {
    inFlight.delete(request);
    lastChange = Date.now();
  };
  page.on("request", (request) => {
    inFlight.add(request);
    lastChange = Date.now();
  });
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  const settleNetwork = async () => {
    const deadline = Date.now() + recipe.networkQuietBoundMs;
    while (inFlight.size > 0 || Date.now() - lastChange < recipe.networkQuietMs) {
      if (Date.now() >= deadline) {
        const unanswered = [...inFlight].map((request) => request.url());
        record({
          source: "timeout",
          message: `network not quiet after ${recipe.networkQuietBoundMs}ms; rendered anyway${unanswered.length === 0 ? "" : `, with these in flight: ${unanswered.join(", ")}`}`,
        });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  page.on("console", (message) => {
    if (message.type() === "error") record({ source: "console", message: message.text() });
  });
  page.on("pageerror", (error) => record({ source: "page", message: String(error) }));
  page.on("requestfailed", (request) => {
    record({ source: "request", message: `${request.url()} ${request.failure()?.errorText ?? ""}`.trim() });
  });

  await page.goto(`${recipe.origin}/iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story`, {
    waitUntil: "load",
  });
  return { page, settleNetwork };
}

/**
 * What the running story says of its viewport, as soon as Storybook has loaded it. `index.json` doesn't say.
 * A build that never gets as far as a loaded story declares nothing, and the render phase's wait reports why.
 */
async function declaredViewport(page: Page): Promise<DeclaredViewport> {
  const declared = await page.waitForFunction(() => {
    type Render = {
      phase?: string;
      story?: { parameters?: { viewport?: unknown }; storyGlobals?: { viewport?: unknown } };
      storyContext?: () => { globals?: { viewport?: unknown } };
    };
    const render = (window as unknown as { __STORYBOOK_PREVIEW__?: { currentRender?: Render } }).__STORYBOOK_PREVIEW__?.currentRender;
    if (render?.story !== undefined) {
      const globals = render.storyContext?.().globals ?? render.story.storyGlobals;
      return { global: globals?.viewport ?? null, parameter: render.story.parameters?.viewport ?? null };
    }
    const { classList } = document.body ?? { classList: null };
    const stopped =
      classList?.contains("sb-show-errordisplay") ||
      classList?.contains("sb-show-nopreview") ||
      ["aborted", "completed", "finished"].includes(render?.phase ?? "");
    return stopped ? { global: null, parameter: null } : false;
  });
  return (await declared.jsonValue()) as DeclaredViewport;
}

/** Waits through Storybook's loaders, render, and play function, then takes the screenshot. */
async function screenshotStory(
  { page, settleNetwork }: OpenedStory,
  job: WorkerJob,
  record: (error: StoryError) => void,
): Promise<Buffer> {
  const { recipe } = job;
  const state = await page.waitForFunction(() => {
    type Preview = { currentRender?: { phase?: string } };
    const body = document.body;
    if (body?.classList.contains("sb-show-errordisplay")) {
      return {
        error:
          document.querySelector("#error-message")?.textContent?.trim() ||
          "Storybook showed its error display",
      };
    }
    if (body?.classList.contains("sb-show-nopreview"))
      return { error: "Storybook found no preview for this story" };
    const phase = (window as unknown as { __STORYBOOK_PREVIEW__?: Preview }).__STORYBOOK_PREVIEW__
      ?.currentRender?.phase;
    if (phase === "completed" || phase === "finished") return { error: null };
    // Not `errored`: a play failure passes through it on the way to `completed`, so seeing it
    // would depend on timing. A render that really ended there shows the error display.
    if (phase === "aborted") return { error: "Storybook aborted the render" };
    return false;
  });
  const { error } = (await state.jsonValue()) as { error: string | null };
  if (error !== null) throw new Error(error);
  const playFailures = await page.evaluate(
    () => (window as unknown as { __SELFIE_PLAY_FAILURES__: string[] }).__SELFIE_PLAY_FAILURES__,
  );
  for (const message of playFailures) record({ source: "play", message });

  await settleNetwork();
  if (recipe.loadImages) {
    // Eager first, since a lazy image below the fold isn't even asked for yet. Sync, since one decoded
    // asynchronously can paint scaled differently from one render to the next.
    await inEveryFrame(page, () => {
      for (const image of document.images) {
        image.loading = "eager";
        image.decoding = "sync";
      }
    });
    await settleNetwork();
    await inEveryFrame(page, () => Promise.all([...document.images].map((image) => image.decode().catch(() => {}))).then(() => undefined));
  }
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(job.settleMs);
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  return page.screenshot({ ...recipe.screenshot, type: "png" });
}

function closeContext(context: BrowserContext | undefined): Promise<void> {
  return withTimeout(Promise.resolve(context?.close()), CLOSE_TIMEOUT_MS, "context close").catch(() => {});
}

async function renderStory(
  browser: () => Promise<Browser>,
  job: WorkerJob,
  files: ReadonlySet<string>,
  story: WorkerStory,
): Promise<WorkerStoryResult> {
  const started = Date.now();
  let errors: StoryError[] = [];
  // A limit for each source, since what reads these asks which sources a story had, and a page
  // that logs without end would otherwise leave no room for a play failure or why a story failed.
  const record = (error: StoryError) => {
    if (errors.filter(({ source }) => source === error.source).length < MAX_ERRORS_PER_SOURCE)
      errors.push(storyError(error));
  };
  let viewport = job.viewport;
  let context: BrowserContext | undefined;
  // The timeout gives up on `work` without stopping it, and the `finally` closes only the context it
  // finds then, so `open` closes one that opens after that, before it loads the story.
  let ended = false;
  const open = async () => {
    const opened = await prepareContext(await browser(), job, files, viewport, record);
    if (ended) {
      await closeContext(opened);
      throw new Error("the story ended while its context opened");
    }
    context = opened;
    return openStory(opened, job, story, record);
  };
  try {
    const work = async () => {
      let opened = await open();
      const declared = resolveViewport(await declaredViewport(opened.page));
      if (declared !== null && "problem" in declared) {
        record({ source: "viewport", message: `${declared.problem} It rendered at the environment's ${viewport.width}x${viewport.height}.` });
      } else if (declared !== null && (declared.size.width !== viewport.width || declared.size.height !== viewport.height)) {
        // Over from nothing rather than resized, since Storybook starts mounting the moment it can say
        // what's declared, and a resize would land at a different point in that from one render to the next,
        // and its play function would run at the wrong size.
        viewport = declared.size;
        opened.page.removeAllListeners();
        await closeContext(context);
        // Replaced once it's closed, since its WebSocket route records until then. Replaced rather than
        // emptied, since a story that timed out meanwhile has already reported these.
        errors = [];
        opened = await open();
      }
      return screenshotStory(opened, job, record);
    };
    // A fresh context per story, so no storage or cache carries over. The outer bound
    // covers what Playwright won't time out, like an evaluate on a page that never answers.
    const png = await withTimeout(
      work(),
      job.storyTimeoutMs,
      `story did not finish within ${job.storyTimeoutMs}ms`,
    );
    await writeFile(path.join(job.outDir, story.file), png);
    return {
      id: story.id,
      status: "ok",
      // From the PNG's IHDR, which the format fixes at the start of the file.
      width: png.readUInt32BE(16),
      height: png.readUInt32BE(20),
      viewport,
      pngSha256: createHash("sha256").update(png).digest("hex"),
      errors,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    record({
      source: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "render",
      message: error instanceof Error ? error.message : String(error),
    });
    return {
      id: story.id,
      status: "failed",
      width: null,
      height: null,
      viewport,
      pngSha256: null,
      errors,
      durationMs: Date.now() - started,
    };
  } finally {
    ended = true;
    await closeContext(context);
  }
}

async function main(): Promise<void> {
  // Decoded as one stream, since a read can end in the middle of a character.
  const job = JSON.parse(await text(process.stdin)) as WorkerJob;
  setTimeout(() => process.exit(3), job.runTimeoutMs).unref();
  // Playwright answers SIGTERM by closing its browsers and leaving the process up, which reads below as
  // a crash to recover from. Exiting has it kill the browser and remove its profile on the way out.
  process.once("SIGTERM", () => process.exit(143));
  const files = await listBuild(job.buildDir);

  const launch = () =>
    chromium.launch({ headless: job.recipe.headless, args: job.launchArgs, timeout: LAUNCH_TIMEOUT_MS });
  let launched = launch();
  const first = await launched;
  // Only the browser knows every locale and time zone it takes, so one it refuses stops the render here
  // rather than failing every story. It opens no story, so it has nothing to record.
  const probe = await prepareContext(first, job, files, job.viewport, () => {});
  await probe.newPage();
  await closeContext(probe);
  // A crash takes out the stories in flight, not the ones still queued, and so does a relaunch that fails.
  const liveBrowser = async (): Promise<Browser> => {
    const held = launched;
    const browser = await held.catch(() => null);
    if (browser?.isConnected()) return browser;
    if (launched === held) launched = launch();
    return launched;
  };

  emit({
    type: "ready",
    runtime: {
      browser: first.version(),
      playwright: PLAYWRIGHT_VERSION,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
  });

  const queue = [...job.stories];
  emit({ type: "started" });
  await Promise.all(
    Array.from({ length: job.concurrency }, async () => {
      for (let story = queue.shift(); story; story = queue.shift()) {
        emit({ type: "story", result: await renderStory(liveBrowser, job, files, story) });
      }
    }),
  );

  await withTimeout(
    launched.then((browser) => browser.close()),
    CLOSE_TIMEOUT_MS,
    "browser close",
  ).catch(() => {});
  emit({ type: "done" }, () => process.exit(0));
}

main().catch((error: unknown) => {
  emit({ type: "fatal", message: error instanceof Error ? error.message : String(error) }, () => process.exit(1));
});
