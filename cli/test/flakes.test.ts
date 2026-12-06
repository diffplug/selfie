import { access, readdir, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RenderOptions } from "selfie-render";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { IMAGES } from "../scripts/storybook-images.ts";
import { runCli } from "../src/cli.ts";
import { encodePng } from "../src/png.ts";
import { openProject } from "../src/project.ts";
import { SKILLS } from "../src/skills.ts";
import { BLUE, createHarness, fakeRender, GREEN, RED, type Harness, writeTestConfig } from "./support.ts";

let h: Harness;
/** What each render makes, in turn. */
let renders: (typeof h.stories)[];

beforeEach(async () => {
  h = await createHarness();
  renders = [];
  let at = 0;
  h.onRender = () => {
    h.stories = renders[Math.min(at++, renders.length - 1)]!;
  };
});
afterEach(() => h.destroy());

const flakes = async (...flags: string[]) => h.cli("flakes", ...flags);

describe("selfie flakes", () => {
  test("says how a long render is going on stderr, and nothing of it on stdout", async () => {
    const asked = Date.now();
    const at = (ms: number) => () => void vi.setSystemTime(asked + ms);
    vi.useFakeTimers({ toFake: ["Date"], now: asked });
    try {
      renders = [
        [
          { id: "a", beforeRendering: at(1_000) },
          { id: "b", beforeRendering: at(21_000) },
          { id: "c", beforeRendering: at(22_000) },
        ],
      ];
      const { code, stderr, json } = await flakes("--times", "2");
      expect(code).toBe(0);
      expect(json.stories).toBe(3);
      expect(stderr.split("\n")).toContain("Render 1 of 2: 2 of 3 stories, 0:21 elapsed, about 0:11 left");
      expect(stderr.split("\n").filter((line) => line.startsWith("Render 1 of 2:"))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("exits 0 with nothing to report when every render is the same", async () => {
    renders = [[{ id: "a" }, { id: "b", color: BLUE }]];
    const { code, json } = await flakes();
    expect(code).toBe(0);
    expect(json).toMatchObject({ schemaVersion: 1, renders: 3, stories: 2, flaky: [] });
  });

  test("says which story's pixels differ, biggest first, with the images to look at", async () => {
    renders = [
      [{ id: "small" }, { id: "big" }, { id: "still" }],
      [{ id: "small", patch: [0, 0, 1, 1, GREEN] }, { id: "big", color: BLUE }, { id: "still" }],
    ];
    const { code, json } = await flakes();
    expect(code).toBe(1);
    expect(json.flaky.map(({ story }: { story: string }) => story)).toEqual(["big", "small"]);
    const [big] = json.flaky;
    expect(big).toMatchObject({ kinds: ["pixels"], distinctImages: 2, errors: [] });
    expect(big.worst.changedPixels).toBe(64);
    expect(big.worst.hunks).toBeUndefined();
    for (const file of Object.values(big.images) as string[]) await access(file);
  });

  test("says when a story's renders differ only by where something is, or by blank space", async () => {
    const [golden, moved, spaced] = await Promise.all([IMAGES.golden, IMAGES.moved, IMAGES.spaced].map(encodePng));
    renders = [
      [{ id: "moved", rawPng: golden }, { id: "spaced", rawPng: golden }],
      [{ id: "moved", rawPng: moved }, { id: "spaced", rawPng: spaced }],
    ];
    const { code, json } = await flakes("--times", "2");
    expect(code).toBe(1);
    const byStory = Object.fromEntries(json.flaky.map((story: { story: string }) => [story.story, story]));
    expect(byStory.moved).toMatchObject({ kinds: ["pixels"], distinctImages: 2, worst: { changedPixels: 0, spacingPixels: 0 } });
    expect(byStory.moved.worst.movedPixels).toBeGreaterThan(0);
    expect(byStory.spaced).toMatchObject({ kinds: ["pixels"], distinctImages: 2, worst: { changedPixels: 0, movedPixels: 0 } });
    expect(byStory.spaced.worst.spacingPixels).toBeGreaterThan(0);
    for (const file of Object.values(byStory.moved.images) as string[]) await access(file);
  });

  test("counts what moved and what's spacing in how different a pair is", async () => {
    const dotted = { ...IMAGES.golden, pixels: IMAGES.golden.pixels.slice() };
    dotted.pixels.set([0, 0, 0], (500 * dotted.width + 500) * 3);
    const [golden, dot, moved] = await Promise.all([IMAGES.golden, dotted, IMAGES.moved].map(encodePng));
    renders = [
      [{ id: "both", rawPng: golden }, { id: "dotted", rawPng: golden }, { id: "moved", rawPng: golden }],
      [{ id: "both", rawPng: dot }, { id: "dotted", rawPng: dot }, { id: "moved", rawPng: golden }],
      [{ id: "both", rawPng: moved }, { id: "dotted", rawPng: golden }, { id: "moved", rawPng: moved }],
    ];
    const { json } = await flakes("--times", "3");
    expect(json.flaky.map(({ story }: { story: string }) => story)).toEqual(["both", "moved", "dotted"]);
    expect(json.flaky[0].worst).toMatchObject({ changedPixels: 0 });
    expect(json.flaky[0].images.other).toContain(`${path.sep}2${path.sep}`);
  });

  test("counts how many different images there were", async () => {
    renders = [[{ id: "a", color: RED }], [{ id: "a", color: BLUE }], [{ id: "a", color: GREEN }]];
    expect((await flakes()).json.flaky[0].distinctImages).toBe(3);
  });

  test("says when a story fails only sometimes", async () => {
    renders = [[{ id: "a" }], [{ id: "a", failed: "boom" }]];
    const { code, json } = await flakes("--times", "2");
    expect(code).toBe(1);
    expect(json.flaky[0].kinds).toContain("failed");
  });

  test("says when the project's own error comes and goes, but not when it always happens", async () => {
    const error = { source: "console" as const, message: "deprecated" };
    renders = [[{ id: "always", errors: [error] }, { id: "sometimes", errors: [error] }], [{ id: "always", errors: [error] }, { id: "sometimes" }]];
    const { json } = await flakes("--times", "2");
    expect(json.flaky).toHaveLength(1);
    expect(json.flaky[0]).toMatchObject({ story: "sometimes", kinds: ["errors"], errors: [{ source: "console", message: "deprecated", renders: 1 }] });
  });

  test("always says when a play function throws, since a review blocks on it, and whether it came and went", async () => {
    const error = { source: "play" as const, message: "not visible" };
    renders = [[{ id: "always", errors: [error] }, { id: "sometimes", errors: [error] }], [{ id: "always", errors: [error] }, { id: "sometimes" }]];
    const { code, json } = await flakes("--times", "2");
    expect(code).toBe(1);
    expect(json.flaky).toEqual([
      expect.objectContaining({ story: "always", kinds: ["play"], errors: [{ source: "play", message: "not visible", renders: 2 }] }),
      expect.objectContaining({ story: "sometimes", kinds: ["errors"], errors: [{ source: "play", message: "not visible", renders: 1 }] }),
    ]);
  });

  test("always says when a story waited on the network, since that's what makes a render unreliable", async () => {
    const error = { source: "timeout" as const, message: "network not quiet" };
    renders = [[{ id: "a", errors: [error] }]];
    const { code, json } = await flakes("--times", "2");
    expect(code).toBe(1);
    expect(json.flaky[0]).toMatchObject({ story: "a", kinds: ["timeout"], distinctImages: 1, worst: null, images: null, errors: [{ renders: 2 }] });
  });

  test.each([
    ["no story matches a pattern", ["--story", "nope--*"], "nope--*"],
    ["the Storybook has no stories", [], "has no stories"],
  ])("fails, rather than passing, when %s", async (_, flags, said) => {
    renders = [[]];
    let rendered = 0;
    const seen = h.onRender;
    h.onRender = (options) => {
      rendered++;
      seen?.(options);
    };
    const { code, json } = await flakes("--times", "2", ...flags);
    expect(code).toBe(2);
    expect(json.error).toMatchObject({ code: "no-stories", message: expect.stringContaining(said) });
    expect(rendered).toBe(1);
  });

  test.each([
    ["the same every time", [RED, RED, RED], { code: 0, flaky: [] }],
    ["different once", [RED, BLUE, BLUE], { code: 1, flaky: [expect.objectContaining({ story: "a", distinctImages: 2 })] }],
  ])("a run that's %s says so, though another run for the project comes between its renders", async (_, colors, expected) => {
    const run = async (times: number, render: Harness["render"]) => {
      let stdout = "";
      const context = { cwd: h.repo, env: { SELFIE_HOME: h.home }, stdout: (text: string) => void (stdout += text), stderr: () => {}, render };
      const code = await runCli(["flakes", "--times", String(times)], context);
      return { code, json: JSON.parse(stdout) };
    };
    let other: Awaited<ReturnType<typeof run>> | undefined;
    let at = 0;
    const { code, json } = await run(colors.length, async (options) => {
      const color = colors[at++]!;
      if (at === colors.length) other = await run(2, fakeRender(() => [{ id: "a", color: BLUE }]));
      return fakeRender(() => [{ id: "a", color }])(options);
    });
    expect({ code, flaky: json.flaky }).toEqual(expected);
    expect(other).toMatchObject({ code: 0, json: { flaky: [] } });
    expect(other!.json.directory).not.toBe(json.directory);
  });

  test("keeps a run's images for a day, and nothing of a run that failed, rendering or comparing", async () => {
    renders = [[{ id: "a" }]];
    const old = (await flakes("--times", "2")).json.directory;
    const recent = (await flakes("--times", "2")).json.directory;
    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await utimes(old, dayAgo, dayAgo);
    renders = [[]];
    expect((await flakes("--times", "2")).code).toBe(2);
    let garbled = 0;
    h.onRender = () => void (h.stories = [{ id: "a", rawPng: Buffer.from(`not a PNG ${garbled++}`) }]);
    expect((await flakes("--times", "2")).code).toBe(2);
    expect(await readdir(path.dirname(old))).toEqual([path.basename(recent)]);
  });

  test("records no batch", async () => {
    renders = [[{ id: "a" }]];
    await flakes();
    const { json } = await h.cli("review");
    const project = await openProject({ cwd: h.repo, env: { SELFIE_HOME: h.home } });
    expect((await project.batches.batchesAt(json.gitSha, json.environment)).map(({ id }) => id)).toEqual([json.batchId]);
    project.close();
  });

  test("asks for at least two renders, as a whole number", async () => {
    renders = [[{ id: "a" }]];
    for (const times of ["1", "many", "2.5"]) {
      const { code, json } = await flakes("--times", times);
      expect(code, times).toBe(2);
      expect(json.error.code).toBe("usage");
    }
  });

  test("passes on which stories, and how many at once", async () => {
    renders = [[{ id: "a" }]];
    const asked: unknown[] = [];
    const seen = h.onRender;
    h.onRender = (options) => {
      asked.push([options.stories, options.concurrency]);
      seen?.(options);
    };
    await flakes("--times", "2", "--story", "a*", "--concurrency", "1");
    expect(asked).toEqual([[["a*"], 1], [["a*"], 1]]);
  });
});

describe("selfie skill", () => {
  test.each(SKILLS)("prints %s, in an agent skill's format", async (name) => {
    const lines: string[] = [];
    const code = await runCli(["skill", name], { cwd: h.repo, env: {}, stdout: (text) => lines.push(text), stderr: () => {} });
    expect(code).toBe(0);
    expect(lines.join("")).toMatch(new RegExp(`^---\\nname: ${name}\\n`));
  });

  test("refuses one it doesn't have", async () => {
    const { code, json } = await h.cli("skill", "nope");
    expect(code).toBe(2);
    expect(json.error.code).toBe("usage");
  });
});

describe("a project's recipe and timings", () => {
  const config = (settings: object) => writeTestConfig(h.repo, settings);
  const seen: RenderOptions[] = [];

  beforeEach(() => {
    seen.length = 0;
    h.stories = [{ id: "a" }];
    h.onRender = (options) => void seen.push(options);
  });

  test("reach the render", async () => {
    await config({ environment: { recipe: { colorScheme: "dark" } }, settleMs: 250, storyTimeoutMs: 9000 });
    expect((await h.cli("render")).code).toBe(0);
    expect(seen[0]).toMatchObject({ environment: { recipe: { colorScheme: "dark", locale: "en-US" } }, settleMs: 250, storyTimeoutMs: 9000 });
  });

  test.each([
    [{ environment: { recipe: { colourScheme: "dark" } } }, "colourScheme"],
    [{ environment: { recipe: { headless: false } } }, "headless"],
    [{ environment: { colorScheme: "dark" } }, "colorScheme"],
    [{ environment: { viewPort: { width: 400, height: 300 } } }, "viewPort"],
    [{ environment: { viewport: { widht: 400 } } }, "widht"],
    [{ environment: "container" }, "environment"],
    [{ environment: 5 }, "environment"],
    [{ settleMs: -1 }, "settleMs"],
    [{ storyTimeoutMs: "soon" }, "storyTimeoutMs"],
    [{ storyTimeoutMs: 0 }, "storyTimeoutMs"],
    [{ storyTimeoutMs: 2 ** 31 }, "storyTimeoutMs"],
    [{ settleMs: 2 ** 31 }, "settleMs"],
  ])("refuses %j as a bad config", async (settings, named) => {
    await config(settings);
    const { code, json } = await h.cli("render");
    expect(code).toBe(2);
    expect(json.error).toMatchObject({ code: "bad-config", message: expect.stringContaining(named) });
  });

  test("--native wins over the runner, and still refuses an environment that isn't an object", async () => {
    await config({ environment: { runner: { kind: "container", image: "playwright:latest", platform: "linux/arm64" } } });
    expect((await h.cli("render", "--native")).code).toBe(0);
    expect(seen[0]).toMatchObject({ environment: { runner: { kind: "native" } } });

    await config({ environment: 5 });
    const { code, json } = await h.cli("render", "--native");
    expect(code).toBe(2);
    expect(json.error).toMatchObject({ code: "bad-config", message: expect.stringContaining("environment") });
  });
});
