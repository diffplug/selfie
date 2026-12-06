import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  failureOf,
  storyFileName,
  toManifestStory,
  totalsOf,
  writeManifest,
  type Manifest,
  type ManifestStory,
} from "../src/manifest.ts";
import type { WorkerStoryResult } from "../src/worker/protocol.ts";

const entry = { id: "a--b", title: "A", name: "B" };
const okResult = (pngSha256 = "aaa"): WorkerStoryResult => ({
  id: "a--b",
  status: "ok",
  width: 10,
  height: 20,
  viewport: { width: 1200, height: 900 },
  pngSha256,
  errors: [],
  durationMs: 5,
});
const failedResult: WorkerStoryResult = {
  id: "a--b",
  status: "failed",
  width: null,
  height: null,
  viewport: { width: 1200, height: 900 },
  pngSha256: null,
  errors: [{ source: "render", message: "boom" }],
  durationMs: 5,
};

describe("storyFileName", () => {
  const japanese = "デザインシステム-コンポーネント-ナビゲーション-ヘッダー--ログイン済み";

  test("keeps an ordinary ID readable", () => {
    expect(storyFileName("app-wall--two-columns")).toMatch(/^app-wall--two-columns-[0-9a-f]{10}\.png$/);
  });

  test.each(["../../evil", "a/b", "..", ".", "", "a\\b", "\u0000", "%2F", "z".repeat(5000), "é✓", "ж".repeat(100), japanese])(
    "%j is one short file name with no dot but its extension",
    (id) => {
      const file = storyFileName(id);
      expect(file).toMatch(/^[A-Za-z0-9_-]+\.png$/);
      expect(file.length).toBeLessThan(100);
    },
  );

  test("gives different IDs different files, even on a filesystem that ignores case", async () => {
    const ids = ["a/b", "a%2Fb", "a b", "a_b", "Same", "same", japanese, `${"z".repeat(80)}1`, `${"z".repeat(80)}2`];
    const dir = await mkdtemp(path.join(os.tmpdir(), "selfie-names-"));
    try {
      for (const id of ids) await writeFile(path.join(dir, storyFileName(id)), id);
      expect(await readdir(dir)).toHaveLength(ids.length);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("toManifestStory", () => {
  test("points an ok story at its file", () => {
    expect(toManifestStory(entry, okResult(), null)).toEqual({
      id: "a--b",
      title: "A",
      name: "B",
      status: "ok",
      file: `stories/${storyFileName("a--b")}`,
      width: 10,
      height: 20,
      viewport: { width: 1200, height: 900 },
      pngSha256: "aaa",
      errors: [],
      durationMs: 5,
    });
  });

  test("gives a failed story no file and keeps its errors", () => {
    const story = toManifestStory(entry, failedResult, null);
    expect(story).toMatchObject({ status: "failed", file: null, width: null, height: null, pngSha256: null });
    expect(story.errors).toEqual([{ source: "render", message: "boom" }]);
  });

  test("reports a story the worker never reached as failed, with the crash", () => {
    const story = toManifestStory(entry, undefined, "worker exited with code 137");
    expect(story.status).toBe("failed");
    expect(story.errors).toEqual([{ source: "worker", message: "worker exited with code 137" }]);
  });
});

test("totalsOf counts stories and failures, a play failure among them", () => {
  const ok = toManifestStory(entry, okResult("aaa"), null);
  const played: ManifestStory = { ...ok, errors: [{ source: "play", message: "expected a dialog" }] };
  const stories = [ok, played, toManifestStory(entry, failedResult, null)];
  expect(totalsOf(stories)).toEqual({ stories: 3, failed: 2 });
});

describe("failureOf", () => {
  const play = { source: "play", message: "expected a dialog" } as const;
  const warning = { source: "console", message: "a warning" } as const;

  test("passes a story that rendered with only warnings", () => {
    expect(failureOf({ status: "ok", errors: [] })).toBeUndefined();
    expect(failureOf({ status: "ok", errors: [warning, { source: "request", message: "aborted" }] })).toBeUndefined();
  });

  test("fails a story that rendered and whose play function threw, for that alone", () => {
    expect(failureOf({ status: "ok", errors: [warning, play] })).toBe("play: expected a dialog");
  });

  test("fails a story with no image for every error it has", () => {
    expect(failureOf({ status: "failed", errors: [warning, { source: "timeout", message: "too slow" }] })).toBe(
      "console: a warning; timeout: too slow",
    );
    expect(failureOf({ status: "failed", errors: [] })).toBe("The story failed to render.");
  });
});
