import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import { REQUEST_HEADER_VALUE, type StoriesView } from "selfie-ui/app";
import { serveLocal, type LocalServer } from "selfie-ui/local";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import type { ToolHost } from "../src/tool-host.ts";
import { resolveRenderSettings } from "../src/config.ts";
import { batchesAtHead } from "../src/project.ts";
import { localReviewSource } from "../src/ui.ts";
import { UNKNOWN_BATCH, h, project, clientDir, review } from "./ui-support.ts";
import { TEST_CONFIG, writeTestConfig } from "./support.ts";

describe("selfie ui", () => {
  const serve = async (command: string, ...argv: string[]) => {
    const stop = new AbortController();
    let stdout = "";
    let stderr = "";
    let onPrinted: () => void;
    const printed = new Promise<void>((resolve) => {
      onPrinted = resolve;
    });
    const exit = runCli([command, ...argv], {
      cwd: h.repo,
      env: { SELFIE_HOME: h.home },
      stdout: (text) => {
        stdout += text;
        onPrinted();
      },
      stderr: (text) => {
        stderr += text;
      },
      render: h.render,
      signal: stop.signal,
      uiClientDir: clientDir,
    });
    await Promise.race([printed, exit]);
    return { stop, exit, json: () => JSON.parse(stdout), stderr: () => stderr };
  };
  const start = (...argv: string[]) => serve("ui", ...argv);

  describe("selfie, with no command", () => {
    const opened: string[] = [];
    const bare = (...argv: string[]) => bareIn(undefined, ...argv);
    /** As a Dor Tool, when given the terminal it tells. */
    const bareIn = async (toolHost: ToolHost | undefined, ...argv: string[]) => {
      const stop = new AbortController();
      let stdout = "";
      let stderr = "";
      let onPrinted: () => void;
      const printed = new Promise<void>((resolve) => {
        onPrinted = resolve;
      });
      const exit = runCli(argv, {
        cwd: h.repo,
        env: { SELFIE_HOME: h.home },
        stdout: (text) => {
          stdout += text;
          onPrinted();
        },
        stderr: (text) => {
          stderr += text;
        },
        openBrowser: (url) => opened.push(url),
        toolHost,
        signal: stop.signal,
        uiClientDir: clientDir,
      });
      await Promise.race([printed, exit]);
      return { stop, exit, json: () => JSON.parse(stdout), stderr: () => stderr };
    };
    const dir = () => path.join(h.repo, TEST_CONFIG.storybookDir);
    const writeBuild = async () => {
      await mkdir(dir(), { recursive: true });
      await writeFile(path.join(dir(), "iframe.html"), "<!doctype html><title>the preview</title>");
      await writeFile(path.join(dir(), "index.json"), JSON.stringify({ entries: { a: { type: "story", id: "a" } } }));
    };
    const config = (fields: Record<string, unknown>) => writeTestConfig(h.repo, fields);
    /** A build the config says how to run, which leaves a mark at the top level it ran from. */
    const buildScript = async () => {
      const script = path.join(h.scratch, "build.mjs");
      await writeFile(script, `import { mkdirSync, writeFileSync } from "node:fs"; writeFileSync("built-here", ""); mkdirSync(${JSON.stringify(dir())}, { recursive: true }); writeFileSync(${JSON.stringify(path.join(dir(), "iframe.html"))}, "built"); writeFileSync(${JSON.stringify(path.join(dir(), "index.json"))}, '{"entries":{}}');`);
      return `node ${script}`;
    };

    beforeEach(() => {
      opened.length = 0;
    });

    test("opens at every story, in a browser, and says where", async () => {
      await writeBuild();
      const { stop, exit, json, stderr } = await bare();
      const { url, port, storybookUrl, batchId } = json();
      expect(url).toBe(`http://127.0.0.1:${port}/`);
      expect(batchId).toBeNull();
      expect(stderr()).toContain(url);
      expect(opened).toEqual([url]);
      const { stories, canRender } = (await (await fetch(`http://127.0.0.1:${port}/api/stories`)).json()) as StoriesView;
      expect(stories).toEqual([{ story: "a", title: "", name: "", render: null }]);
      expect(canRender).toBe(true);
      expect(await (await fetch(`${storybookUrl}iframe.html`)).text()).toContain("the preview");
      stop.abort();
      expect(await exit).toBe(0);
    });

    test("--no-open leaves the browser alone", async () => {
      await writeBuild();
      const { stop, exit } = await bare("--no-open");
      expect(opened).toEqual([]);
      stop.abort();
      expect(await exit).toBe(0);
    });

    test("as a Dor Tool, tells the terminal which port is the page's, opens no browser, and lets its frame show a story", async () => {
      await writeBuild();
      const told: unknown[] = [];
      const { stop, exit, json } = await bareIn({ serving: (page) => told.push(page) });
      const { url, port, storybookUrl } = json();
      expect(told).toEqual([{ port, path: "/" }]);
      expect(opened).toEqual([]);
      // Its frame is at an origin only it knows, so the Storybook can't name it. The review page still refuses.
      expect((await fetch(`${storybookUrl}iframe.html`)).headers.get("content-security-policy")).toBeNull();
      expect((await fetch(url)).headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      stop.abort();
      expect(await exit).toBe(0);
    });

    test("--dev serves the client from its source, on the one port, behind the same checks", async () => {
      await writeBuild();
      // The adapter says here when it answers a request Vite already has.
      const adapterErrors = vi.spyOn(console, "error");
      const { stop, exit, json } = await bare("--dev");
      const { url, port } = json();
      const page = await fetch(`${url}stories/a`);
      const text = await page.text();
      expect(text).toContain('src="/src/client/main.tsx"');
      expect(text).toContain('<meta name="selfie-scope"');
      // Its inline script runs by this nonce alone.
      const nonce = /<script type="module" nonce="([^"]+)"/.exec(text)![1];
      const policy = page.headers.get("content-security-policy");
      expect(policy).toContain(`script-src 'self' 'nonce-${nonce}';`);
      expect(policy).toContain("frame-ancestors 'none'");
      const favicon = /rel="icon"[^>]*href="([^"]+)"/.exec(text)![1]!;
      for (const module of ["src/client/main.tsx", "@vite/client", favicon.slice(1)]) {
        const answer = await fetch(`${url}${module}`);
        expect(answer.status, module).toBe(200);
        // Vite answers these itself, with the headers every response gets.
        expect(answer.headers.get("content-security-policy"), module).toBe(policy);
        expect(answer.headers.get("x-frame-options"), module).toBe("DENY");
        expect(answer.headers.get("cross-origin-resource-policy"), module).toBe("same-origin");
      }
      expect((await fetch(`${url}assets/nope.js`)).status).toBe(404);
      expect((await fetch(`${url}api/stories`)).status).toBe(200);
      expect((await fetch(`${url}src/client/main.tsx`, { headers: { origin: "https://evil.example" } })).status).toBe(403);
      // As a page is told of an edit.
      const token = /const wsToken = "([^"]+)"/.exec(await (await fetch(`${url}@vite/client`)).text())![1];
      const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`, "vite-hmr");
      await new Promise((resolve, reject) => {
        socket.onmessage = ({ data }) => resolve(expect(JSON.parse(data as string)).toEqual({ type: "connected" }));
        socket.onerror = reject;
      });
      // An open page doesn't hold it up.
      stop.abort();
      expect(await exit).toBe(0);
      expect(adapterErrors.mock.calls.filter(([error]) => (error as { code?: string }).code === "ERR_HTTP_HEADERS_SENT")).toEqual([]);
      adapterErrors.mockRestore();
    });

    test("runs the config's build command first, from the Git top level, saying what it is", async () => {
      const command = await buildScript();
      await config({ buildCommand: command });
      const { stop, exit, json, stderr } = await bare();
      expect(stderr()).toContain(`Building: ${command}`);
      expect(await (await fetch(`${json().storybookUrl}iframe.html`)).text()).toBe("built");
      await expect(readdir(h.repo)).resolves.toContain("built-here");
      stop.abort();
      expect(await exit).toBe(0);
    });

    test("--no-build doesn't run it", async () => {
      await writeBuild();
      await config({ buildCommand: await buildScript() });
      const { stop, exit, stderr } = await bare("--no-build");
      expect(stderr()).not.toContain("Building:");
      await expect(readdir(h.repo)).resolves.not.toContain("built-here");
      stop.abort();
      expect(await exit).toBe(0);
    });

    test("with no build yet, still serves, for the page to say what to do", async () => {
      const { stop, exit, json, stderr } = await bare();
      expect(stderr()).toContain("There's no built Storybook");
      expect(opened).toEqual([json().url]);
      const { canRender, setup } = (await (await fetch(`${json().url}api/stories`)).json()) as StoriesView;
      expect(canRender).toBe(false);
      expect(setup?.buildCommand).toBe(TEST_CONFIG.buildCommand);
      stop.abort();
      expect(await exit).toBe(0);
    });

    test("says so if the build fails", async () => {
      await config({ buildCommand: "exit 3" });
      const failing = await bare();
      expect(await failing.exit).toBe(2);
      expect(failing.json().error.code).toBe("build-failed");
    });

    test("doesn't spend a build finding out the config is bad", async () => {
      await config({ buildCommand: await buildScript(), notAKey: true });
      const refused = await bare();
      expect(await refused.exit).toBe(2);
      expect(refused.json().error.code).toBe("bad-config");
      await expect(readdir(h.repo)).resolves.not.toContain("built-here");
    });

    test.each([[""], ["  "], [3]])("refuses a build command of %j", async (buildCommand) => {
      await config({ buildCommand });
      const refused = await bare("--no-build");
      expect(await refused.exit).toBe(2);
      expect(refused.json().error.code).toBe("bad-config");
    });

    test("refuses a bad port, an argument, and takes an unknown word for a command", async () => {
      const port = await bare("--port", "http");
      expect(await port.exit).toBe(2);
      expect(port.json().error.code).toBe("usage");
      const unknown = await bare("frobnicate");
      expect(await unknown.exit).toBe(2);
      expect(unknown.json().error.message).toContain("Unknown command");
    });

    test("record and review never run the config's build, unless told to", async () => {
      h.stories = [{ id: "a" }];
      await writeBuild();
      await config({ buildCommand: await buildScript() });
      for (const command of ["render", "review"]) {
        expect((await h.cli(command)).code, command).not.toBe(2);
        await expect(readdir(h.repo)).resolves.not.toContain("built-here");
      }
      await rm(path.join(h.repo, "built-here"), { force: true });
      const built = await h.cli("render", "--build");
      expect(built.code).toBe(0);
      await expect(readdir(h.repo)).resolves.toContain("built-here");
    });
  });

  test("hosts the config's Storybook on a port of its own, saying where", async () => {
    const dir = path.join(h.repo, TEST_CONFIG.storybookDir);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "iframe.html"), "<!doctype html><title>the preview</title>");
    const { stop, exit, json } = await start();
    const { port, storybookUrl, url } = json();
    expect(new URL(storybookUrl).port).not.toBe(String(port));
    const frame = await fetch(`${storybookUrl}iframe.html`);
    expect(await frame.text()).toContain("the preview");
    // They're each told about the other, whichever name the review page is open under.
    expect(frame.headers.get("content-security-policy")).toBe(`frame-ancestors 'self' http://127.0.0.1:${port} http://localhost:${port}`);
    expect((await fetch(url)).headers.get("content-security-policy")).toContain(`frame-src ${new URL(storybookUrl).origin};`);
    stop.abort();
    expect(await exit).toBe(0);
    await expect(fetch(storybookUrl)).rejects.toThrow();
  });

  test("prints one document with its URL, serves on it, and stops when told", async () => {
    const { stop, exit, json, stderr } = await start();
    const { url, port, batchId } = json();
    expect(url).toBe(`http://127.0.0.1:${port}/`);
    expect(batchId).toBeNull();
    expect(stderr()).toContain("Serving");
    const page = await fetch(url);
    expect(await page.text()).toContain("the client");
    expect((await fetch(`${url}api/stories`)).status).toBe(200);
    stop.abort();
    expect(await exit).toBe(0);
    await expect(fetch(url)).rejects.toThrow();
  });

  test("stopping during a render the page asked for stops that render, and waits for it before closing the store", async () => {
    const dir = path.join(h.repo, TEST_CONFIG.storybookDir);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "iframe.html"), "<!doctype html>");
    await writeFile(path.join(dir, "index.json"), JSON.stringify({ entries: { a: { type: "story", id: "a" } } }));
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached!: () => void;
    const rendering = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let given: AbortSignal | undefined;
    h.onRender = (options) => {
      given = options.signal;
    };
    h.stories = [
      {
        id: "a",
        beforeRendering: () => {
          reached();
          return released;
        },
      },
    ];
    const { stop, exit, json } = await start();
    const { url } = json();
    const asked = fetch(`${url}api/renders`, {
      method: "POST",
      headers: { origin: url.slice(0, -1), "content-type": "application/json", "x-selfie-request": REQUEST_HEADER_VALUE },
      body: JSON.stringify({ stories: ["a"] }),
    }).catch(() => null);
    await rendering;
    stop.abort();
    expect(given?.aborted).toBe(true);
    const early = await Promise.race([exit.then(() => "exited"), new Promise((resolve) => setTimeout(() => resolve("waiting"), 100))]);
    expect(early).toBe("waiting");
    release();
    expect(await exit).toBe(0);
    await asked;
    // Recorded while the store was still open: the stub renders on after the signal, where a real render stops.
    const { environmentId } = await resolveRenderSettings(project.repo, { native: undefined });
    expect((await batchesAtHead(project, environmentId)).batches.map(({ status }) => status)).toEqual(["complete"]);
  });

  test("opens at a batch if it's given one, and refuses one it doesn't know", async () => {
    h.stories = [{ id: "a" }];
    const { batchId } = (await review()).json;
    const { stop, exit, json } = await start(batchId);
    expect(json().url).toMatch(new RegExp(`/batches/${batchId}$`));
    expect(json().batchId).toBe(batchId);
    stop.abort();
    expect(await exit).toBe(0);

    for (const [batch, code] of [
      [UNKNOWN_BATCH, "unknown-batch"],
      ["nope", "bad-batch-id"],
    ] as const) {
      const refused = await start(batch);
      expect(await refused.exit).toBe(2);
      expect(refused.json().error.code).toBe(code);
    }
  });

  test("refuses a bad port or extra arguments", async () => {
    for (const argv of [["--port", "99999"], ["--port", "http"], [UNKNOWN_BATCH, UNKNOWN_BATCH]]) {
      const refused = await start(...argv);
      expect(await refused.exit, argv.join(" ")).toBe(2);
      expect(refused.json().error.code).toBe("usage");
    }
  });

  test("says how to build the client if it isn't built", async () => {
    const empty = await mkdtemp(path.join(tmpdir(), "selfie-ui-empty-"));
    try {
      let stdout = "";
      const code = await runCli(["ui"], {
        cwd: h.repo,
        env: { SELFIE_HOME: h.home },
        stdout: (text) => {
          stdout += text;
        },
        stderr: () => {},
        uiClientDir: empty,
      });
      expect(code).toBe(2);
      expect(JSON.parse(stdout).error).toMatchObject({ code: "ui-not-built", message: expect.stringContaining("pnpm") });
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  test("closing waits for a request still being answered, which may read the store", async () => {
    let reached!: () => void;
    const answering = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let answered = false;
    const source = localReviewSource(project);
    const server = await serveLocal({
      source: {
        ...source,
        storiesView: async () => {
          reached();
          await released;
          const view = await source.storiesView();
          answered = true;
          return view;
        },
      },
      port: 0,
      clientDir,
    });
    const asked = fetch(`${server.url}api/stories`).catch(() => null);
    await answering;
    const closed = server.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await closed;
    expect(answered).toBe(true);
    await asked;
  });

  test("listens only on loopback", async () => {
    const source = localReviewSource(project);
    const server: LocalServer = await serveLocal({ source, port: 0, clientDir });
    try {
      expect((await fetch(`${server.url}api/stories`)).status).toBe(200);
      const external = Object.values(networkInterfaces())
        .flat()
        .filter((address) => address !== undefined && !address.internal && address.family === "IPv4");
      for (const address of external) {
        await expect(fetch(`http://${address!.address}:${server.port}/api/stories`)).rejects.toThrow();
      }
    } finally {
      await server.close();
    }
  });
});
