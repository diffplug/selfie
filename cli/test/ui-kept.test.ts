// What a local page keeps past a restart of its server, and the folder it's on.
import { mkdir, utimes } from "node:fs/promises";
import path from "node:path";
import { createLocalApp } from "selfie-ui/local";
import { describe, expect, test } from "vitest";
import { keptIn } from "../src/kept.ts";
import { keptFile } from "../src/paths.ts";
import { localReviewSource } from "../src/ui.ts";
import { clientDir, get, h, keptPath, project, put, review, PORT } from "./ui-support.ts";

const session = async () => (await (await get("/api/session")).json()) as { folder: string; latestBatchId: string | null; kept: Record<string, string> };
const keep = (key: string, value: unknown) => put(`/api/kept/${encodeURIComponent(key)}`, JSON.stringify({ value }));

describe("a page's session", () => {
  test("names only the folder, and the newest batch recorded on its branch", async () => {
    expect(await session()).toEqual({ folder: path.basename(h.repo), latestBatchId: null, kept: {} });
    h.stories = [{ id: "a" }];
    const { json } = await review();
    expect((await session()).latestBatchId).toBe(json.batchId);
  });

  test("keeps a value until it's forgotten, and past a restart of the server", async () => {
    expect((await keep("selfie:notes:", "[1]")).status).toBe(200);
    expect((await keep("selfie:notes-open", "1")).status).toBe(200);
    expect((await session()).kept).toEqual({ "selfie:notes:": "[1]", "selfie:notes-open": "1" });
    expect((await keep("selfie:notes-open", null)).status).toBe(200);

    const restarted = createLocalApp({ source: localReviewSource(project, { kept: keptIn(keptPath()) }), port: () => PORT, clientDir });
    const again = await restarted.request("/api/session", { headers: { host: `127.0.0.1:${PORT}` } });
    expect(((await again.json()) as { kept: unknown }).kept).toEqual({ "selfie:notes:": "[1]" });
  });

  test("refuses a key that isn't the page's own, and a value that isn't text or is too long", async () => {
    expect((await keep("other", "1")).status).toBe(400);
    expect((await keep("selfie:notes:", 1)).status).toBe(400);
    expect((await keep("selfie:notes:", "x".repeat(1_000_001))).status).toBe(400);
    expect((await session()).kept).toEqual({});
  });
});

describe("the kept file", () => {
  test("is one per folder", () => {
    expect(keptFile(project.directory, "/a/worktree")).toBe(keptFile(project.directory, "/a/worktree"));
    expect(keptFile(project.directory, "/a/worktree")).not.toBe(keptFile(project.directory, "/another/worktree"));
    expect(path.dirname(keptFile(project.directory, "/a/worktree"))).toBe(path.join(project.directory, "kept"));
  });

  test("loses no key to writes at once", async () => {
    const kept = keptIn(keptPath());
    await Promise.all(Array.from({ length: 20 }, (_, at) => kept.write(`selfie:${at}`, String(at))));
    expect(Object.keys(await kept.read())).toHaveLength(20);
  });

  test("loses no key to two servers on one folder writing at once", async () => {
    // Each `selfie ui` on the folder makes its own.
    const servers = [keptIn(keptPath()), keptIn(keptPath())];
    await Promise.all(Array.from({ length: 20 }, (_, at) => servers[at % 2]!.write(`selfie:${at}`, String(at))));
    expect(Object.keys(await servers[0]!.read())).toHaveLength(20);
  });

  test("isn't stopped for long by a server that died writing it", async () => {
    await mkdir(`${keptPath()}.lock`);
    const died = new Date(Date.now() - 60_000);
    await utimes(`${keptPath()}.lock`, died, died);
    await keptIn(keptPath()).write("selfie:a", "1");
    expect(await keptIn(keptPath()).read()).toEqual({ "selfie:a": "1" });
  });

  test("lets only one of the writes waiting on a dead server's lock take it over", async () => {
    // Each round is a race that the old takeover lost about one time in six, so fifty all but always catch it.
    for (let round = 0; round < 50; round++) {
      const file = path.join(h.scratch, `taken-over-${round}.json`);
      await mkdir(`${file}.lock`, { recursive: true });
      const died = new Date(Date.now() - 60_000);
      await utimes(`${file}.lock`, died, died);
      const servers = [keptIn(file), keptIn(file)];
      await Promise.all(Array.from({ length: 20 }, (_, at) => servers[at % 2]!.write(`selfie:${at}`, String(at))));
      expect(Object.keys(await servers[0]!.read())).toHaveLength(20);
    }
  });

  test("reads as nothing kept when it's gone or isn't what it should be", async () => {
    expect(await keptIn(path.join(h.scratch, "missing.json")).read()).toEqual({});
    expect(await keptIn(path.join(h.scratch, "not-yet", "kept.json")).read()).toEqual({});
  });

});
