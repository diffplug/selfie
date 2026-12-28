// The commands against real Git, a real store, and real files, with only the browser replaced.
import { access, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ANOTHER_KIND, decodeImage, TEST_CONFIG, writeTestConfig } from "./support.ts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DIFF_TAG, readRecord } from "selfie-ui/derived";
import { encodePng } from "../src/png.ts";
import { openProject } from "../src/project.ts";
import { BLUE, commit, createHarness, git, GREEN, RED, solid, type Harness } from "./support.ts";

/** How many times the differ ran, wherever it was called from, so a test can show it didn't. */
const differ = vi.hoisted(() => ({ calls: 0 }));
vi.mock("selfie-ui/differ", async (original) => {
  const actual = await original<typeof import("selfie-ui/differ")>();
  return {
    ...actual,
    diffImages: (...args: Parameters<typeof actual.diffImages>) => {
      differ.calls += 1;
      return actual.diffImages(...args);
    },
  };
});

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await h.destroy();
});

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );
const reasons = (list: readonly any[]) => list.map(({ reason }) => reason);
const review = (...flags: string[]) => h.cli("review", ...flags);
const writeConfig = (config: object) => writeTestConfig(h.repo, config);
const projectDirectory = async () => path.join(h.home, (await readdir(h.home)).find((name) => name !== "d1.env")!);

/** Reviews and approves all, so `h.stories` are what a later batch compares with. */
async function approveAll(): Promise<void> {
  const { json } = await review();
  expect((await h.cli("approve", json.batchId, "--all")).code).toBe(0);
}

describe("a first review, with nothing approved", () => {
  beforeEach(() => {
    h.stories = [{ id: "a--one" }, { id: "a--two", color: BLUE }];
  });

  test("reports every story as added, with a current image, and exits 1", async () => {
    const { code, json, stderr } = await review();
    expect(code).toBe(1);
    expect(json.schemaVersion).toBe(2);
    expect(json.comparedWith).toEqual({ source: "approvals", sha: null, batch: null });
    expect(json.gitSha).toBe(git(h.repo, "rev-parse", "HEAD"));
    expect(json.dirtyPaths).toEqual([]);
    expect(json.environment).toMatch(/^container-linux-arm64-/);
    expect(json.counts).toEqual({ stories: 2, unchanged: 0, changed: 0, added: 2, removed: 0, undecided: 2 });
    expect(reasons(json.blockers)).toEqual(["added-unapproved", "added-unapproved"]);
    for (const difference of json.differences) {
      expect(difference.state).toBe("added");
      expect(await exists(difference.current)).toBe(true);
      expect(difference.golden).toBeNull();
      expect(difference).not.toHaveProperty("diff");
      expect(difference.imageHash).toMatch(/^[0-9a-f]{64}$/);
      expect((await decodeImage(await readFile(difference.current))).width).toBe(8);
    }
    expect(stderr).toContain("Recorded batch");
    expect(stderr).toMatch(/Timings: render \d+ ms, store \d+ ms, compare \d+ ms, diff \d+ ms, total \d+ ms/);
  });

  test("leaves out what the document no longer carries", async () => {
    const { json } = await review();
    for (const key of ["status", "storybookDir", "outputDir", "initScriptSha256", "timings", "baseline", "baselineSha", "needsAttention"]) {
      expect(json).not.toHaveProperty(key);
    }
  });

  test("approve --all leaves a later batch nothing to report", async () => {
    const first = await review();
    const approved = await h.cli("approve", first.json.batchId, "--all");
    expect(approved.code).toBe(0);
    expect(approved.json.actor).toBe("tester@example.com");
    expect(approved.json.decided.map(({ story }: any) => story)).toEqual(["a--one", "a--two"]);
    expect(approved.json.undecided).toEqual([]);

    const second = await review();
    expect(second.code).toBe(0);
    expect(second.json.differences).toEqual([]);
    expect(second.json.counts).toMatchObject({ stories: 2, unchanged: 2, undecided: 0 });
    expect(second.json.blockers).toEqual([]);
    expect(second.json.next).toEqual([]);
  });

  test("the next step is to look, and approve", async () => {
    const { json } = await review();
    expect(json.next.join(" ")).toContain(`npx selfie.dev approve ${json.batchId}`);
  });
});

describe("comparing with what's approved", () => {
  beforeEach(async () => {
    h.stories = [{ id: "a--one" }, { id: "a--two" }, { id: "b--three" }];
    await approveAll();
  });

  test("computes a pixel diff and writes both images, only for what changed, and no diff image", async () => {
    h.stories = [
      { id: "a--one", patch: [2, 3, 4, 2, [90, 30, 30]] },
      { id: "a--two" },
      { id: "b--three" },
    ];
    const { code, json } = await review();
    expect(code).toBe(1);
    expect(json.counts).toMatchObject({ changed: 1, unchanged: 2, undecided: 1 });
    expect(reasons(json.blockers)).toEqual(["changed-unapproved"]);

    const [difference] = json.differences;
    expect(difference.imageHash).not.toBe(difference.goldenHash);
    expect(difference.pixelDiff).toEqual({
      current: { width: 8, height: 8 },
      golden: { width: 8, height: 8 },
      hunks: [{ current: { x: 2, y: 3, width: 4, height: 2 }, golden: { x: 2, y: 3, width: 4, height: 2 }, kind: "changed", changedPixels: 8, moved: [] }],
      changedPixels: 8,
      movedPixels: 0,
      spacingPixels: 0,
      totalPixels: 64,
      boundingBox: { x: 2, y: 3, width: 4, height: 2 },
      firstChanged: { x: 2, y: 3 },
      maxChannelDelta: 110,
    });
    expect((await decodeImage(await readFile(difference.current))).pixels[(3 * 8 + 2) * 3]).toBe(90);
    expect((await decodeImage(await readFile(difference.golden))).pixels[(3 * 8 + 2) * 3]).toBe(200);
    expect(difference).not.toHaveProperty("diff");
    expect((await readdir(path.dirname(difference.current))).sort()).toEqual(["current.png", "golden.png"]);

    const storiesDir = path.dirname(path.dirname(difference.current));
    expect(await readdir(storiesDir)).toHaveLength(1);
    expect(json.next.join(" ")).toContain(`npx selfie.dev diff ${json.batchId} <story>`);
  });

  test("keeps each changed pair's record, reuses one it holds, and replaces one it can't read", async () => {
    h.stories = [{ id: "a--one", patch: [2, 3, 4, 2, [90, 30, 30]] }, { id: "a--two" }, { id: "b--three" }];
    const { json } = await review();
    const [{ imageHash, goldenHash, pixelDiff }] = json.differences;
    const pair = { current: imageHash, golden: goldenHash };
    const project = await openProject({ cwd: h.repo, env: { SELFIE_HOME: h.home } });
    try {
      const kept = async () => readRecord(new TextDecoder().decode((await project.derived.get(pair, DIFF_TAG))!));
      expect(await kept()).toEqual({ differ: 1, diff: pixelDiff, keys: [expect.stringMatching(/^4x2>4x2:[0-9a-f]{64}:[0-9a-f]{64}$/)] });

      const planted = { ...(await kept())!, diff: { ...pixelDiff, changedPixels: 7 } };
      await project.derived.put(pair, DIFF_TAG, new TextEncoder().encode(JSON.stringify(planted)));
      expect((await review(json.batchId)).json.differences[0].pixelDiff.changedPixels).toBe(7);

      await project.derived.put(pair, DIFF_TAG, new TextEncoder().encode("{ not a record"));
      expect((await review(json.batchId)).json.differences[0].pixelDiff).toEqual(pixelDiff);
      expect((await kept())?.diff).toEqual(pixelDiff);
    } finally {
      project.close();
    }
  });

  test("runs no differ for a pair whose record it holds", async () => {
    h.stories = [{ id: "a--one", patch: [2, 3, 4, 2, [90, 30, 30]] }, { id: "a--two", color: BLUE }, { id: "b--three" }];
    differ.calls = 0;
    const { json } = await review();
    expect(differ.calls).toBe(2);
    differ.calls = 0;
    const again = await review(json.batchId);
    expect(differ.calls).toBe(0);
    expect(again.json.differences.map(({ pixelDiff }: any) => pixelDiff)).toEqual(json.differences.map(({ pixelDiff }: any) => pixelDiff));
  });

  test("reports images of different sizes", async () => {
    h.stories = [{ id: "a--one", width: 10, height: 4 }, { id: "a--two" }, { id: "b--three" }];
    const { code, json } = await review();
    expect(code).toBe(1);
    const [difference] = json.differences;
    expect(difference.pixelDiff).toMatchObject({
      current: { width: 10, height: 4 },
      golden: { width: 8, height: 8 },
    });
    expect(await exists(difference.current)).toBe(true);
    expect(await exists(difference.golden)).toBe(true);
    expect(reasons(json.blockers)).toEqual(["changed-unapproved"]);
    const painted = await h.cli("diff", json.batchId, "a--one");
    expect(await decodeImage(await readFile(painted.json.diff))).toMatchObject({ width: 10, height: 4 });
  });

  test("shows removals, and they block until approved", async () => {
    h.stories = [{ id: "a--one" }, { id: "a--two" }];
    await commit(h.repo, "second");
    const { code, json } = await review();
    expect(code).toBe(1);
    expect(reasons(json.blockers)).toEqual(["removed"]);
    expect(json.differences[0]).toMatchObject({ story: "b--three", state: "removed", current: null });
    expect(await exists(json.differences[0].golden)).toBe(true);
    expect(json.counts.removed).toBe(1);

    const approved = await h.cli("approve", json.batchId, "--all");
    expect(approved.json.decided).toEqual([{ story: "b--three", state: "removed", imageHash: null }]);
    expect((await h.cli("review", json.batchId)).code).toBe(0);
    expect((await review()).json.differences).toEqual([]);
  });

  test("a filter limits what's rendered, and doesn't call the rest removed", async () => {
    const { code, json } = await review("--story", "a--*");
    expect(code).toBe(0);
    expect(json.counts).toMatchObject({ stories: 2, removed: 0 });
    expect(json.filter).toEqual({ patterns: ["a--*"], notRendered: 1 });
    expect(json.differences).toEqual([]);
    expect(json.blockers).toEqual([]);
  });

  test("a filter still reports a matching story that's gone", async () => {
    h.stories = [{ id: "a--one" }, { id: "b--three" }];
    const { code, json } = await review("--story", "a--*");
    expect(code).toBe(1);
    expect(json.differences.map(({ story }: any) => story)).toEqual(["a--two"]);
    expect(json.filter.notRendered).toBe(1);
  });

  test("a pattern matching nothing is a mistake, not a pass", async () => {
    const none = await review("--story", "nope--*");
    expect(none.code).toBe(2);
    expect(none.json.error).toMatchObject({ code: "no-stories", message: expect.stringContaining("nope--*") });

    const some = await review("--story", "a--*", "--story", "nope--*");
    expect(some.code).toBe(1);
    expect(some.json.blockers).toEqual([{ story: null, reason: "pattern-unmatched", detail: "nope--*" }]);
  });

  test("approvals cross environments of one kind, and no others", async () => {
    await writeConfig({ environment: { viewport: { width: 640, height: 480 } } });
    expect((await review()).json.counts).toMatchObject({ added: 0, unchanged: 3 });
    await writeConfig(ANOTHER_KIND);
    expect((await review()).json.counts).toMatchObject({ added: 3, unchanged: 0 });

    await writeTestConfig(h.repo);
    expect((await review()).json.counts).toMatchObject({ added: 0, unchanged: 3 });
  });
});

describe("selfie diff", () => {
  const PATCHED = [{ id: "a--one", patch: [2, 3, 4, 2, [90, 30, 30]] as const }, { id: "a--two" }, { id: "b--three" }];
  let first: string;
  beforeEach(async () => {
    h.stories = [{ id: "a--one" }, { id: "a--two" }, { id: "b--three" }];
    first = (await review()).json.batchId;
    expect((await h.cli("approve", first, "--all")).code).toBe(0);
    h.stories = PATCHED;
  });

  test("paints a changed story's highlight beside its images, with the pixel diff review reported", async () => {
    const { json: reviewed } = await review();
    const [difference] = reviewed.differences;
    differ.calls = 0;
    const { code, json } = await h.cli("diff", reviewed.batchId, "a--one");
    expect(code).toBe(0);
    expect(differ.calls).toBe(1);
    expect(json).toEqual({
      schemaVersion: 1,
      batchId: reviewed.batchId,
      story: "a--one",
      comparedWith: { source: "approvals", sha: null, batch: null },
      imageHash: difference.imageHash,
      goldenHash: difference.goldenHash,
      diff: path.join(path.dirname(difference.current), "diff.png"),
      pixelDiff: difference.pixelDiff,
    });
    const diff = await decodeImage(await readFile(json.diff));
    expect([...diff.pixels.subarray((3 * 8 + 2) * 3, (3 * 8 + 2) * 3 + 3)]).toEqual([255, 0, 80]);
    expect(diff.pixels[0]).toBe(diff.pixels[1]);
  });

  test("reports the record it holds, and works one out and keeps it when it holds none it can read", async () => {
    const { json: reviewed } = await review();
    const [{ imageHash, goldenHash, pixelDiff }] = reviewed.differences;
    const pair = { current: imageHash, golden: goldenHash };
    const project = await openProject({ cwd: h.repo, env: { SELFIE_HOME: h.home } });
    try {
      const kept = async () => readRecord(new TextDecoder().decode((await project.derived.get(pair, DIFF_TAG))!));
      await project.derived.put(pair, DIFF_TAG, new TextEncoder().encode(JSON.stringify({ ...(await kept())!, diff: { ...pixelDiff, changedPixels: 7 } })));
      expect((await h.cli("diff", reviewed.batchId, "a--one")).json.pixelDiff.changedPixels).toBe(7);

      await project.derived.put(pair, DIFF_TAG, new TextEncoder().encode("{ not a record"));
      expect((await h.cli("diff", reviewed.batchId, "a--one")).json.pixelDiff).toEqual(pixelDiff);
      expect((await kept())?.diff).toEqual(pixelDiff);
    } finally {
      project.close();
    }
  });

  test("works on a batch no review exported, and with --baseline writes beside that review's images", async () => {
    const second = (await h.cli("render")).json.batchId;
    const painted = await h.cli("diff", second, "a--one");
    expect(painted.code).toBe(0);
    expect(await exists(painted.json.diff)).toBe(true);

    const against = await h.cli("diff", second, "a--one", "--baseline", first);
    expect(against.code).toBe(0);
    expect(against.json.comparedWith).toEqual({ source: "given", sha: null, batch: first });
    expect(against.json.diff).toContain(path.join(second, "against", first, "stories"));
    expect(against.json.pixelDiff).toEqual(painted.json.pixelDiff);
  });

  test.each([
    ["an unchanged story", ["a--two"], "not-changed", "a--two is unchanged"],
    ["a story that isn't there", ["z--nothing"], "not-changed", "z--nothing isn't a story"],
    ["no story", [], "usage", "Expected"],
    ["two stories", ["a--one", "a--two"], "usage", "Expected"],
  ])("refuses %s with exit 2", async (_, stories, code, message) => {
    const { batchId } = (await review()).json;
    const refused = await h.cli("diff", batchId, ...stories);
    expect(refused.code).toBe(2);
    expect(refused.json.error).toMatchObject({ code, message: expect.stringContaining(message) });
  });

  test("refuses an added story, since it has one image, and a bad or unknown batch", async () => {
    h.stories = [...PATCHED, { id: "c--new" }];
    const { batchId } = (await review()).json;
    const added = await h.cli("diff", batchId, "c--new");
    expect(added.json.error).toMatchObject({ code: "not-changed", message: expect.stringContaining("is added") });
    expect((await h.cli("diff", "../escape", "a--one")).json.error.code).toBe("bad-batch-id");
    expect((await h.cli("diff", "00000000-0000-4000-8000-000000000009", "a--one")).json.error.code).toBe("unknown-batch");
  });
});

describe("a store from before a schema change", () => {
  test("says to delete it, rather than only that a column is missing", async () => {
    h.stories = [{ id: "a--one" }];
    // A built Storybook a render can be known by, so the next review looks up its render key, in the CLI's own table.
    const build = path.join(h.repo, TEST_CONFIG.storybookDir);
    await mkdir(build, { recursive: true });
    await writeFile(path.join(build, "iframe.html"), "<html></html>");
    await writeFile(path.join(build, "index.json"), '{"entries":{}}');
    await review();
    const [slug] = await readdir(h.home);
    const db = new DatabaseSync(path.join(h.home, slug!, "store.db"));
    db.exec("ALTER TABLE render_keys RENAME COLUMN batch_id TO run_id");
    db.close();
    const { code, json } = await review();
    expect(code).toBe(2);
    expect(json.error).toMatchObject({ code: "old-store", message: expect.stringContaining("delete it") });
  });

  test("points a store from before schema versions to the reset", async () => {
    h.stories = [{ id: "a--one" }];
    await review();
    const [slug] = await readdir(h.home);
    const db = new DatabaseSync(path.join(h.home, slug!, "store.db"));
    db.exec("DROP TABLE schema_version; DROP INDEX commits_by_sha; ALTER TABLE commits RENAME COLUMN sha_bytes TO sha");
    db.close();
    const { code, json } = await review();
    expect(code).toBe(2);
    expect(json.error).toMatchObject({ code: "old-store", message: expect.stringContaining("OPERATIONS.md#resetting-a-project-store") });
  });

  test("says to update Selfie for a store a newer one set up", async () => {
    h.stories = [{ id: "a--one" }];
    await review();
    const [slug] = await readdir(h.home);
    const db = new DatabaseSync(path.join(h.home, slug!, "store.db"));
    db.exec("UPDATE schema_version SET version = version + 1");
    db.close();
    const { code, json } = await review();
    expect(code).toBe(2);
    expect(json.error).toMatchObject({ code: "newer-store", message: expect.stringContaining("Update Selfie") });
  });

  test("says so on opening one from before integer keys, which fails at making an index", async () => {
    h.stories = [{ id: "a--one" }];
    await review();
    const [slug] = await readdir(h.home);
    const db = new DatabaseSync(path.join(h.home, slug!, "store.db"));
    db.exec("DROP INDEX batches_by_commit; ALTER TABLE render_batches RENAME COLUMN commit_key TO git_sha");
    db.close();
    const { code, json } = await review();
    expect(code).toBe(2);
    expect(json.error).toMatchObject({ code: "old-store" });
  });
});

describe("selfie.config.json", () => {
  test("is required, by anything that renders, and says how to get one", async () => {
    await rm(path.join(h.repo, "selfie.config.json"));
    const { code, json } = await h.cli("render");
    expect(code).toBe(2);
    expect(json.error).toMatchObject({ code: "no-config", message: expect.stringContaining('{"storybookDir":"storybook-static","buildCommand":"npm run build-storybook"}') });
    expect(json.error.message).toContain("npx selfie.dev skill quickstart");
  });

  test("that can't be read says so, rather than that there's none", async () => {
    await rm(path.join(h.repo, "selfie.config.json"));
    await mkdir(path.join(h.repo, "selfie.config.json"));
    const { code, json } = await h.cli("render");
    expect(code).toBe(2);
    expect(json.error).toMatchObject({ code: "bad-config", message: expect.stringContaining("Can't read") });
  });

  test.each(["storybookDir", "buildCommand"])("must say %s", async (key) => {
    const { [key as keyof typeof TEST_CONFIG]: _, ...rest } = TEST_CONFIG;
    await writeFile(path.join(h.repo, "selfie.config.json"), JSON.stringify(rest));
    const { code, json } = await h.cli("render");
    expect(code).toBe(2);
    expect(json.error).toMatchObject({ code: "bad-config", message: expect.stringContaining(key) });
  });

  test.each(["--storybook-dir", "--build-command"])("has no %s flag to get around it", async (flag) => {
    expect((await h.cli("render", flag, "x")).code).toBe(2);
  });

  beforeEach(() => {
    h.stories = [{ id: "a--one" }];
  });

  test("gives the environment and the init script", async () => {
    await writeFile(path.join(h.repo, "freeze.js"), "frozen();");
    await writeConfig({ environment: { scale: 2 }, initScript: "freeze.js" });
    let seen: any;
    h.onRender = (options) => {
      seen = options;
    };
    await review();
    expect(seen.initScript).toBe("frozen();");
    expect(seen.environment.scale).toBe(2);
  });

  test("uses the pinned default with no file", async () => {
    let seen: any;
    h.onRender = (options) => {
      seen = options;
    };
    await review();
    expect(seen.environment.scale).toBe(1);
    expect(seen.initScript).toBeUndefined();
  });

  test.each([
    [{ initScript: "../outside.js" }, "must be inside"],
    [{ initScript: "missing.js" }, "Can't read the init script"],
    [[1], "must hold a JSON object"],
  ])("refuses %j", async (config, message) => {
    await writeFile(path.join(h.repo, "selfie.config.json"), JSON.stringify(Array.isArray(config) ? config : { ...TEST_CONFIG, ...config }));
    const { code, json } = await review();
    expect(code).toBe(2);
    expect(json.error).toMatchObject({ code: "bad-config", message: expect.stringContaining(message) });
  });

  test("refuses config paths that leave the repository through a symlink", async () => {
    const outsideScript = path.join(h.scratch, "outside.js");
    await writeFile(outsideScript, "outside();");
    await symlink(outsideScript, path.join(h.repo, "linked.js"));
    await writeConfig({ initScript: "linked.js" });
    expect((await review()).json.error).toMatchObject({ code: "bad-config", message: expect.stringContaining("symlink") });

    await mkdir(path.join(h.scratch, "outside-storybook"));
    await symlink(path.join(h.scratch, "outside-storybook"), path.join(h.repo, "linked-storybook"));
    await writeConfig({ storybookDir: "linked-storybook" });
    expect((await review()).json.error).toMatchObject({ code: "bad-config", message: expect.stringContaining("symlink") });
  });

  test("reports an unusable config path as bad config", async () => {
    await writeConfig({ initScript: "bad\0path" });
    expect((await review()).json.error).toMatchObject({ code: "bad-config" });
  });

  test("refuses what isn't JSON", async () => {
    await writeFile(path.join(h.repo, "selfie.config.json"), "{nope");
    const { json } = await review();
    expect(json.error.code).toBe("bad-config");
  });
});

describe("decisions", () => {
  beforeEach(async () => {
    h.stories = [{ id: "a--one" }, { id: "a--two" }, { id: "b--three" }];
    await approveAll();
    h.stories = [{ id: "a--one", color: BLUE }, { id: "a--two", color: BLUE }, { id: "b--three", color: GREEN }];
  });

  test("a pattern decides only what it matches", async () => {
    const { json } = await review();
    const approved = await h.cli("approve", json.batchId, "--story", "a--*");
    expect(approved.code).toBe(0);
    expect(approved.json.decided.map(({ story }: any) => story)).toEqual(["a--one", "a--two"]);
    expect(approved.json.undecided).toEqual([{ story: "b--three", state: "changed" }]);

    const partway = await h.cli("review", json.batchId);
    expect(partway.code).toBe(1);
    expect(partway.json.blockers).toEqual([{ story: "b--three", reason: "changed-unapproved", detail: null }]);

    expect((await h.cli("approve", json.batchId, "--story", "b--*")).code).toBe(0);
    expect((await h.cli("review", json.batchId)).code).toBe(0);
  });

  test("taking back an approval blocks, until an approval replaces it", async () => {
    const { json } = await review();
    const nothing = await h.cli("unapprove", json.batchId, "--all");
    expect(nothing.json.decided).toEqual([]);
    expect(nothing.json.skipped.map(({ story }: any) => story)).toEqual(["a--one", "a--two", "b--three"]);

    await h.cli("approve", json.batchId, "--story", "a--*");
    const taken = await h.cli("unapprove", json.batchId, "--all", "--actor", "agent-7");
    expect(taken.code).toBe(0);
    expect(taken.json).toMatchObject({ decision: "undone", actor: "agent-7" });
    expect(taken.json.decided.map(({ story }: any) => story)).toEqual(["a--one", "a--two"]);
    expect(taken.json.skipped).toEqual([{ story: "b--three", state: "changed" }]);

    const next = await review();
    expect(next.code).toBe(1);
    expect(next.json.blockers[0]).toEqual({ story: "a--one", reason: "changed-unapproved", detail: null });
    expect(next.json.differences[0].decision).toMatchObject({ decision: "undone", actor: "agent-7" });
    expect(next.json.counts.undecided).toBe(3);

    await h.cli("approve", next.json.batchId, "--all");
    expect((await h.cli("review", next.json.batchId)).code).toBe(0);
  });

  test("a decision holds for that image only", async () => {
    const { json } = await review();
    await h.cli("approve", json.batchId, "--all");
    h.stories = [{ id: "a--one", color: GREEN }, { id: "a--two", color: BLUE }, { id: "b--three", color: GREEN }];
    const next = await review();
    expect(next.code).toBe(1);
    expect(next.json.blockers.map(({ story }: any) => story)).toEqual(["a--one"]);
  });

  test("a typo in a pattern exits 1, and decides nothing", async () => {
    const { json } = await review();
    const typo = await h.cli("approve", json.batchId, "--story", "c--*");
    expect(typo.code).toBe(1);
    expect(typo.json.unmatchedPatterns).toEqual(["c--*"]);
    expect(typo.json.decided).toEqual([]);
  });

  test("needs --all or a pattern, and refuses both", async () => {
    const { json } = await review();
    expect((await h.cli("approve", json.batchId)).json.error.code).toBe("usage");
    expect((await h.cli("approve", json.batchId, "--all", "--story", "a*")).code).toBe(2);
  });

  test("refuses what isn't a batch ID before it reaches a path, and reports an unknown one", async () => {
    const traversal = await h.cli("approve", "../../..", "--all");
    expect(traversal.code).toBe(2);
    expect(traversal.json.error.code).toBe("bad-batch-id");
    const unknown = await h.cli("approve", "00000000-0000-4000-8000-000000000000", "--all");
    expect(unknown.code).toBe(2);
    expect(unknown.json.error.code).toBe("unknown-batch");
  });
});

describe("dirty trees", () => {
  beforeEach(async () => {
    h.stories = [{ id: "a--one" }];
    await approveAll();
    h.stories = [{ id: "a--one", color: BLUE }];
  });

  test("an approval made on a dirty tree holds after the commit", async () => {
    await writeFile(path.join(h.repo, "file.txt"), "edited\n");
    const dirty = await review();
    expect(dirty.code).toBe(1);
    expect(dirty.json.dirtyPaths).toEqual(["file.txt"]);
    expect((await h.cli("approve", dirty.json.batchId, "--all")).code).toBe(0);

    const sha = await commit(h.repo, "edited");
    const after = await review();
    expect(after.code).toBe(0);
    expect(after.json.gitSha).toBe(sha);
    expect(after.json.dirtyPaths).toEqual([]);
    expect(after.json.differences).toEqual([]);
    expect(after.json.counts).toMatchObject({ unchanged: 1, undecided: 0 });
    expect(after.json.blockers).toEqual([]);
  });

  test("approving a batch at an earlier commit counts at the commits since", async () => {
    await commit(h.repo, "second");
    const { json } = await review();
    await commit(h.repo, "third");
    await h.cli("approve", json.batchId, "--all");
    const after = await review();
    expect(after.code).toBe(0);
    expect(after.json.gitSha).not.toBe(json.gitSha);
    expect(after.json.differences).toEqual([]);
  });

  test("a HEAD that moves during the render fails the review", async () => {
    h.onRender = () => {
      h.onRender = undefined;
      git(h.repo, "commit", "--quiet", "--allow-empty", "-m", "moved");
    };
    const { code, json } = await review();
    expect(code).toBe(2);
    expect(json.error.code).toBe("head-moved");
  });
});

describe("what blocks", () => {
  test("a failed story blocks, and approving everything skips it", async () => {
    h.stories = [{ id: "a--one" }, { id: "a--two", failed: "boom" }];
    const { code, json } = await review();
    expect(code).toBe(1);
    expect(json.blockers).toContainEqual({ story: "a--two", reason: "failed", detail: "render: boom" });

    const approved = await h.cli("approve", json.batchId, "--all");
    expect(approved.json.skipped).toEqual([{ story: "a--two", state: "failed" }]);
    const after = await h.cli("review", json.batchId);
    expect(after.code).toBe(1);
    expect(after.json.blockers).toEqual([{ story: "a--two", reason: "failed", detail: "render: boom" }]);
  });

  test("a play function that throws blocks, can't be approved, and keeps what it left to look at", async () => {
    h.stories = [
      { id: "a--play", errors: [{ source: "play", message: "the play failed" }, { source: "console", message: "noise" }] },
      { id: "a--fine" },
    ];
    const first = await review();
    expect(first.code).toBe(1);
    expect(first.json.blockers).toContainEqual({ story: "a--play", reason: "failed", detail: "play: the play failed" });
    expect(first.json.failures[0]).toMatchObject({ story: "a--play", failure: "play: the play failed" });
    expect(await exists(first.json.failures[0].current)).toBe(true);

    const approved = await h.cli("approve", first.json.batchId, "--all");
    expect(approved.json.skipped).toEqual([{ story: "a--play", state: "failed" }]);
    const after = await h.cli("review", first.json.batchId);
    expect(after.code).toBe(1);
    expect(after.json.blockers).toEqual([{ story: "a--play", reason: "failed", detail: "play: the play failed" }]);

    // Once it's fixed, it's the one thing left to look at.
    await commit(h.repo, "fixes the play function");
    h.stories = [{ id: "a--play" }, { id: "a--fine" }];
    const fixed = await review();
    expect(fixed.json.counts).toMatchObject({ unchanged: 1, added: 1 });
    expect(fixed.json.differences.map(({ story, state }: any) => [story, state])).toEqual([["a--play", "added"]]);
  });

  test("a PNG the store refuses fails that story alone", async () => {
    const alpha = await encodePng(solid(4, 4, RED));
    alpha[25] = 0; // IHDR color type, so its checksum no longer matches
    h.stories = [{ id: "a--one" }, { id: "a--bad", rawPng: alpha }];
    const { code, json } = await review();
    expect(code).toBe(1);
    expect(json.blockers[0]).toMatchObject({ story: "a--bad", reason: "failed" });
    expect(json.blockers[0].detail).toContain("The store refused its image");
    expect(json.counts).toMatchObject({ stories: 2, added: 1 });
  });
});

describe("a batch pruned from disk", () => {
  test("can still be reviewed and decided on, since its facts are in the store", async () => {
    h.stories = [{ id: "a--one" }, { id: "a--two" }];
    await approveAll();
    h.stories = [{ id: "a--one", color: BLUE }];
    await commit(h.repo, "second");
    const { json } = await review();
    const [difference] = json.differences;
    const batchDir = path.join(await projectDirectory(), "batches", json.batchId);
    expect(await exists(path.dirname(difference.current))).toBe(true);
    await rm(batchDir, { recursive: true });

    const blocked = await h.cli("review", json.batchId);
    expect(blocked.code).toBe(1);
    expect(reasons(blocked.json.blockers)).toEqual(["changed-unapproved", "removed"]);
    await rm(batchDir, { recursive: true });

    const approved = await h.cli("approve", json.batchId, "--all");
    expect(approved.code).toBe(0);
    expect(approved.json.decided[0].imageHash).toBe(difference.imageHash);
    expect((await h.cli("review", json.batchId)).code).toBe(0);
  });

  test("still knows it was recorded dirty, with no file to say so", async () => {
    h.stories = [{ id: "a--one" }];
    await writeFile(path.join(h.repo, "file.txt"), "edited\n");
    const { json } = await review();
    git(h.repo, "checkout", "--", "file.txt");
    await rm(path.join(await projectDirectory(), "batches", json.batchId), { recursive: true });
    expect((await h.cli("review", json.batchId)).json.dirty).toBe(true);
  });

  test("still knows its filter", async () => {
    h.stories = [{ id: "a--one" }, { id: "b--two" }];
    await approveAll();
    const { json } = await review("--story", "a--*");
    await rm(path.join(await projectDirectory(), "batches", json.batchId), { recursive: true });
    const again = await h.cli("review", json.batchId);
    expect(again.code).toBe(0);
    expect(again.json.filter).toEqual({ patterns: ["a--*"], notRendered: 1 });
    expect(again.json.differences).toEqual([]);
  });
});

describe("untrusted names", () => {
  const isInside = (root: string, file: string) => path.resolve(file).startsWith(`${path.resolve(root)}${path.sep}`);

  test.each(["../../../../escape", "..", "a/b/../../c", "x\\y", ".hidden", `${"z".repeat(400)}--long`, "%2e%2e%2fup", "Same", "same"])(
    "story ID %j lands inside the batch's directory",
    async (id) => {
      h.stories = [{ id: "plain", color: BLUE }];
      const baselineStories = [{ id, color: RED }];
      await approveAll();
      h.stories = [...h.stories, ...baselineStories];
      const { json } = await review();
      const batchesRoot = path.join(await projectDirectory(), "batches", json.batchId);
      for (const { current, golden } of json.differences) {
        for (const file of [current, golden]) {
          if (file !== null) expect(isInside(batchesRoot, file)).toBe(true);
        }
      }
      expect(await readdir(h.scratch)).toEqual(expect.arrayContaining(["home", "repo"]));
      expect(await readdir(h.scratch)).toHaveLength(2);
    },
  );

  test("IDs differing only by case get different directories", async () => {
    h.stories = [{ id: "Same", color: RED }, { id: "same-other", color: BLUE }];
    const { json } = await review();
    const directories = json.differences.map(({ current }: any) => path.dirname(current));
    expect(new Set(directories).size).toBe(2);
  });

  test("a manifest path outside the render fails that story, and nothing outside is read", async () => {
    const secret = path.join(h.scratch, "secret.png");
    await writeFile(secret, await encodePng(solid(2, 2, GREEN)));
    h.stories = [
      { id: "a--escape", fileOverride: path.relative(path.join(h.home, "x", "render", "y"), secret) },
      { id: "a--absolute", fileOverride: secret },
      { id: "a--fine" },
    ];
    const { code, json } = await review();
    expect(code).toBe(1);
    const failed = json.blockers.filter(({ reason }: any) => reason === "failed");
    expect(failed.map(({ story }: any) => story)).toEqual(["a--absolute", "a--escape"]);
    for (const { detail } of failed) expect(detail).toContain("The render is unusable");
    expect(json.counts.added).toBe(1);
  });

  test("a symlink in place of an image fails that story", async () => {
    const secret = path.join(h.scratch, "secret.png");
    await writeFile(secret, await encodePng(solid(2, 2, GREEN)));
    h.stories = [{ id: "a--link", symlinkTo: secret }];
    const { json } = await review();
    expect(json.blockers[0].detail).toContain("isn't a regular file");
  });
});

describe("local data", () => {
  test("never touches d1.env beside the project directories, and keeps to one project directory", async () => {
    await mkdir(h.home, { recursive: true });
    const tokenFile = path.join(h.home, "d1.env");
    await writeFile(tokenFile, "TOKEN=secret\n");
    h.stories = [{ id: "a--one" }];
    const { stdout } = await review();
    expect(stdout).not.toContain("secret");
    expect(await readFile(tokenFile, "utf8")).toBe("TOKEN=secret\n");
    const entries = await readdir(h.home);
    expect(entries.sort()).toEqual(["d1.env", expect.stringMatching(/^local-[0-9a-f]{16}$/)]);
  });

  test("keeps the newest 20 batch directories, and leaves no render directory behind", async () => {
    h.stories = [{ id: "a--one" }];
    const first = await review();
    let last = first;
    for (let i = 0; i < 21; i++) last = await review();
    const projectDir = await projectDirectory();
    const batches = await readdir(path.join(projectDir, "batches"));
    expect(batches).toHaveLength(20);
    expect(batches).toContain(last.json.batchId);
    expect(batches).not.toContain(first.json.batchId);
    expect(await readdir(path.join(projectDir, "render"))).toEqual([]);

    // The oldest was pruned, and can still be acted on.
    expect((await h.cli("approve", first.json.batchId, "--all")).code).toBe(0);
  });

  test("leaves no render directory behind when the render fails", async () => {
    const context = {
      cwd: h.repo,
      env: { SELFIE_HOME: h.home },
      stdout: () => {},
      stderr: () => {},
      render: async () => {
        throw new Error("Docker is unavailable");
      },
    };
    const { runCli } = await import("../src/cli.ts");
    expect(await runCli(["review"], context)).toBe(2);
    expect(await readdir(path.join(await projectDirectory(), "render")).catch(() => [])).toEqual([]);
  });
});

describe("the build command", () => {
  test("runs first, in a shell, and a failure stops the review with exit 2", async () => {
    h.stories = [{ id: "a--one" }];
    await writeConfig({ buildCommand: "exit 3" });
    const failed = await review("--build");
    expect(failed.code).toBe(2);
    expect(failed.json.error).toMatchObject({ code: "build-failed", message: expect.stringContaining("exit code 3") });

    await writeConfig({ buildCommand: `echo built > "${path.join(h.scratch, "marker")}"` });
    const ok = await review("--build");
    expect(ok.code).toBe(1);
    expect(await readFile(path.join(h.scratch, "marker"), "utf8")).toBe("built\n");
  });
});
