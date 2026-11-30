import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { decodeImage, TEST_CONFIG, writeTestConfig } from "./support.ts";
import { MAX_DERIVED_PAIRS, type HeldDerived } from "selfie-ui/api";
import { type StoriesView } from "selfie-ui/app";
import { DIFF_TAG, readRecord } from "selfie-ui/derived";
import { SYNC_LIMITS } from "selfie-ui/sync-api";
import { describe, expect, test } from "vitest";
import { BLUE, commit, git } from "./support.ts";
import { UNKNOWN_HASH, UNKNOWN_BATCH, h, project, review, get, change, put, decideOn, viewOf, approveAll } from "./ui-support.ts";

const ON = { batchId: "00000000-0000-4000-8000-000000000001", gitSha: "e".repeat(40) };

describe("which batch", () => {
  test("says where a batch stands against this checkout", async () => {
    h.stories = [{ id: "a" }];
    const { batchId } = (await review()).json;
    const head = git(h.repo, "rev-parse", "HEAD");
    expect(await (await get(`/api/batches/${batchId}/context`)).json()).toEqual({ head, branch: "main", pullRequest: null });
    git(h.repo, "checkout", "--quiet", "-b", "topic");
    const moved = await commit(h.repo, "on a branch");
    expect(await (await get(`/api/batches/${batchId}/context`)).json()).toEqual({ head: moved, branch: "topic", pullRequest: null });
    expect((await get(`/api/batches/${UNKNOWN_BATCH}/context`)).status).toBe(404);
  });

  const newest = async () => ((await (await get("/api/stories")).json()) as StoriesView);

  test("says the commit, with no batch yet", async () => {
    expect(await newest()).toMatchObject({ head: git(h.repo, "rev-parse", "HEAD"), newestBatchId: null });
  });

  test("is the newest finished one at HEAD, in this environment", async () => {
    h.stories = [{ id: "a" }];
    const { environment } = (await review()).json;
    const second = (await review()).json.batchId;
    expect((await newest()).newestBatchId).toBe(second);

    // A review still recording, or crashed, can't be compared.
    const recording = await project.batches.beginBatch({
      gitSha: git(h.repo, "rev-parse", "HEAD"),
      environment,
      scale: 1,
      viewport: { width: 1200, height: 900 },
      dirty: false,
    });
    expect((await newest()).newestBatchId).toBe(second);
    const unfinished = await get(`/api/batches/${recording.id}`);
    expect(unfinished.status).toBe(409);
    expect(await unfinished.json()).toMatchObject({ error: { code: "batch-not-finished" } });

    await commit(h.repo, "moved on");
    expect((await newest()).newestBatchId).toBeNull();
    // Though a batch of an earlier commit is still there to view.
    expect((await get(`/api/batches/${second}`)).status).toBe(200);
  });

  test("refuses a bad batch ID and an unknown one, with distinct answers, on every batch route", async () => {
    for (const [batch, status, code] of [
      ["not-a-batch", 400, "bad-batch-id"],
      ["..%2f..", 400, "bad-batch-id"],
      [UNKNOWN_BATCH, 404, "unknown-batch"],
    ] as const) {
      for (const response of [
        await get(`/api/batches/${batch}`),
        await get(`/api/batches/${batch}/unchanged`),
        await get(`/api/batches/${batch}/context`),
        await decideOn(batch, "approved", [{ story: "a", imageHash: UNKNOWN_HASH }]),
      ]) {
        expect(response.status, batch).toBe(status);
        expect(await response.json()).toMatchObject({ error: { code } });
      }
    }
  });
});

describe("the batch view", () => {
  test("gives counts, blockers, and states, and never a file path", async () => {
    h.stories = [{ id: "same" }, { id: "differs" }, { id: "gone" }, { id: "breaks" }];
    await approveAll();
    h.stories = [
      { id: "same", errors: [{ source: "play", message: "It threw" }] },
      { id: "differs", color: BLUE },
      { id: "fresh" },
      { id: "breaks", failed: "It broke" },
    ];
    const { json } = await review();
    const response = await get(`/api/batches/${json.batchId}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const view = (await response.json()) as any;
    expect(view.counts).toEqual({ stories: 4, unchanged: 0, changed: 1, added: 1, removed: 1, failed: 2, undecided: 3 });
    expect(view.rows.map(({ story, state }: any) => [story, state])).toEqual([
      ["breaks", "failed"],
      ["differs", "changed"],
      ["fresh", "added"],
      ["same", "failed"],
      ["gone", "removed"],
    ]);
    expect(view.blockers.map(({ reason }: any) => reason).sort()).toEqual(["added-unapproved", "changed-unapproved", "failed", "failed", "removed"]);
    expect(view.rows.find(({ story }: any) => story === "same")).toMatchObject({ failure: "play: It threw", imageHash: expect.any(String) });
    expect(view.rows.find(({ story }: any) => story === "breaks")).toMatchObject({ failure: "render: It broke", imageHash: null });
    // A row's pixels are in its pair's record, which a page reads for itself.
    const differs = view.rows.find(({ story }: any) => story === "differs");
    expect(differs).not.toHaveProperty("pixelDiff");
    const { held } = (await (await change("/api/derived/read", { tag: DIFF_TAG, pairs: [{ current: differs.imageHash, golden: differs.goldenHash }] })).json()) as { held: HeldDerived[] };
    expect(readRecord(held[0]!.text)?.diff).toMatchObject({ changedPixels: 64 });
    expect(view.outsideFilter).toBe(0);
    expect(view.actor).toBe("tester@example.com");
    expect(view.siblings.map(({ id }: any) => id)).toContain(json.batchId);

    const text = JSON.stringify(view);
    expect(text).not.toContain(h.home);
    expect(text).not.toContain(h.repo);
  });

  test("lists unchanged stories only when asked", async () => {
    h.stories = [{ id: "same" }, { id: "also-same" }];
    const approved = await approveAll();
    const { json } = await review();
    expect((await viewOf(json.batchId)).rows).toEqual([]);
    const { rows } = (await (await get(`/api/batches/${json.batchId}/unchanged`)).json()) as any;
    expect(rows.map(({ story, state }: any) => [story, state])).toEqual([
      ["also-same", "unchanged"],
      ["same", "unchanged"],
    ]);
    expect(approved).not.toBe(json.batchId);
  });

  test("says which batch each row's reference came from", async () => {
    h.stories = [{ id: "a" }];
    const first = await approveAll();
    expect((await viewOf(first)).rows[0].goldenBatchId).toBeUndefined();
    h.stories = [{ id: "a", color: BLUE }];
    const [row] = (await viewOf((await review()).json.batchId)).rows;
    expect(row).toMatchObject({ state: "changed", goldenBatchId: first, goldenStorybookUrl: null });
  });
});

describe("a batch's scale", () => {
  test("comes from the project's environment and reaches the view", async () => {
    h.stories = [{ id: "a--one" }];
    const standard = (await review()).json;
    expect((await viewOf(standard.batchId)).batch.scale).toBe(1);
    await writeTestConfig(h.repo, { environment: { scale: 1.5 } });
    const scaled = (await review()).json;
    expect(scaled.environment).not.toBe(standard.environment);
    expect((await viewOf(scaled.batchId)).batch.scale).toBe(1.5);
  });
});

describe("a batch that reused an earlier render", () => {
  test("its view says which batch really rendered it, and a rendered batch's says none", async () => {
    const build = path.join(h.repo, TEST_CONFIG.storybookDir);
    await mkdir(build);
    await writeFile(path.join(build, "iframe.html"), "<html></html>");
    h.stories = [{ id: "a--one" }];
    const rendered = (await h.cli("review")).json;
    await commit(h.repo, "elsewhere");
    const reused = (await h.cli("review")).json;
    expect(reused.reusedFromBatch).toBe(rendered.batchId);
    expect((await viewOf(rendered.batchId)).batch.reusedFromBatch).toBeNull();
    expect((await viewOf(reused.batchId)).batch.reusedFromBatch).toBe(rendered.batchId);
  });
});

describe("images", () => {
  test("serves a stored image, privately, by its hash", async () => {
    h.stories = [{ id: "a" }];
    const view = await viewOf((await review()).json.batchId);
    const [{ imageHash }] = view.rows;
    const response = await get(`/api/images/${imageHash}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("cache-control")).toMatch(/^private\b/);
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const image = await decodeImage(new Uint8Array(await response.arrayBuffer()));
    expect(image).toMatchObject({ width: 8, height: 8 });
  });

  test("refuses anything but a hash before it reaches the store", async () => {
    const bad = ["abc", UNKNOWN_HASH.toUpperCase().replace(/0/g, "A"), `${UNKNOWN_HASH}0`, "z".repeat(64), "..%2f..%2fstore.db", "%2e%2e%2f%2e%2e%2fsecret.txt"];
    for (const hash of bad) {
      const response = await get(`/api/images/${hash}`);
      expect(response.status, hash).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "bad-image-hash" } });
    }
    expect((await get(`/api/images/${UNKNOWN_HASH}`)).status).toBe(404);
    expect((await get(`/api/diffs/nope/${UNKNOWN_HASH}`)).status).toBe(400);
    expect((await get(`/api/diffs/${UNKNOWN_HASH}/nope/image`)).status).toBe(400);
    expect((await get(`/api/diffs/${UNKNOWN_HASH}/${UNKNOWN_HASH}`)).status).toBe(404);
    expect((await get(`/api/diffs/${UNKNOWN_HASH}/${UNKNOWN_HASH}/image`)).status).toBe(404);
  });

  test("computes a diff on demand, and still works once the batch's directory is pruned", async () => {
    h.stories = [{ id: "a" }];
    await approveAll();
    h.stories = [{ id: "a", patch: [1, 2, 1, 1, BLUE] }];
    const { batchId } = (await review()).json;
    const batches = path.join(project.directory, "batches");
    expect(await readdir(batches)).toContain(batchId);
    await rm(path.join(batches, batchId), { recursive: true });

    const [row] = (await viewOf(batchId)).rows;
    const url = `/api/diffs/${row.imageHash}/${row.goldenHash}`;
    const stats = await get(url);
    expect(await stats.json()).toEqual({
      current: { width: 8, height: 8 },
      golden: { width: 8, height: 8 },
      hunks: [{ current: { x: 1, y: 2, width: 1, height: 1 }, golden: { x: 1, y: 2, width: 1, height: 1 }, kind: "changed", changedPixels: 1, moved: [] }],
      changedPixels: 1,
      movedPixels: 0,
      spacingPixels: 0,
      totalPixels: 64,
      boundingBox: { x: 1, y: 2, width: 1, height: 1 },
      firstChanged: { x: 1, y: 2 },
      maxChannelDelta: 170,
    });
    // Addressed by content, as the image is, so a browser needn't ask twice.
    expect(stats.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    const image = await get(`${url}/image`);
    expect(image.status).toBe(200);
    expect(image.headers.get("cache-control")).toMatch(/^private\b/);
    const { pixels, width } = await decodeImage(new Uint8Array(await image.arrayBuffer()));
    expect([...pixels.subarray((2 * width + 1) * 3, (2 * width + 1) * 3 + 3)]).toEqual([255, 0, 80]);
    expect((await get(`/api/images/${row.goldenHash}`)).status).toBe(200);
    expect((await get(`/api/images/${row.imageHash}`)).status).toBe(200);
  });

  test("a diff's stats and image asked for together both answer", async () => {
    h.stories = [{ id: "a" }];
    await approveAll();
    h.stories = [{ id: "a", color: BLUE }];
    const [row] = (await viewOf((await review()).json.batchId)).rows;
    const url = `/api/diffs/${row.imageHash}/${row.goldenHash}`;
    const [stats, image] = await Promise.all([get(url), get(`${url}/image`)]);
    expect([stats.status, image.status]).toEqual([200, 200]);
    expect((await get(`/api/diffs/${UNKNOWN_HASH}/${row.goldenHash}`)).status).toBe(404);
    expect((await get(`/api/diffs/${UNKNOWN_HASH}/${row.goldenHash}/image`)).status).toBe(404);
  });

  test("reads the records a review kept, many at once, and never works out one it lacks", async () => {
    h.stories = [{ id: "a" }, { id: "b" }];
    await approveAll();
    h.stories = [{ id: "a", color: BLUE }, { id: "b", patch: [1, 2, 1, 1, BLUE] }];
    const { batchId } = (await review()).json;
    const [first, second] = (await viewOf(batchId)).rows.map(({ imageHash, goldenHash }: { imageHash: string; goldenHash: string }) => ({ current: imageHash, golden: goldenHash }));
    const missing = { current: UNKNOWN_HASH, golden: first.golden };
    const read = async (body: unknown) => change("/api/derived/read", body);

    const response = await read({ tag: DIFF_TAG, pairs: [second, missing, first] });
    expect(response.status).toBe(200);
    const { held } = (await response.json()) as { held: HeldDerived[] };
    expect(held.map(({ current, golden }) => ({ current, golden }))).toEqual([second, first]);
    expect(held.map(({ text }) => readRecord(text))).toEqual([expect.objectContaining({ differ: 1 }), expect.objectContaining({ differ: 1 })]);
    // Both images are here, but no review kept this pair, so it's the page's to work out.
    expect(await (await read({ tag: DIFF_TAG, pairs: [{ current: first.golden, golden: first.current }] })).json()).toEqual({ held: [] });
    expect(await (await read({ tag: "diff-0", pairs: [first] })).json()).toEqual({ held: [] });

    for (const bad of [{ tag: "Diff 1", pairs: [] }, { tag: DIFF_TAG, pairs: [{ current: "nope", golden: first.golden }] }, { tag: DIFF_TAG, pairs: Array.from({ length: MAX_DERIVED_PAIRS + 1 }, () => first) }]) {
      const refused = await read(bad);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ error: { code: "bad-request" } });
    }
    expect(await (await read({ tag: DIFF_TAG, pairs: Array.from({ length: MAX_DERIVED_PAIRS }, () => first) })).json()).toMatchObject({ held: { length: MAX_DERIVED_PAIRS } });
  });

  test("keeps what a page worked out of a pair, as it was sent, and only from the review page", async () => {
    h.stories = [{ id: "a" }];
    await approveAll();
    h.stories = [{ id: "a", color: BLUE }];
    const [{ imageHash, goldenHash }] = (await viewOf((await review()).json.batchId)).rows;
    // The other way round, which no review kept.
    const pair = { current: goldenHash, golden: imageHash };
    const url = `/api/derived/${pair.current}/${pair.golden}/${DIFF_TAG}`;
    const heldNow = async () => ((await (await change("/api/derived/read", { tag: DIFF_TAG, pairs: [pair] })).json()) as { held: HeldDerived[] }).held;
    const refusedWith = async (response: Response, status: number, code: string) => {
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ error: { code } });
    };

    await refusedWith(await put(url, "{}", { origin: "https://evil.example" }), 403, "bad-origin");
    await refusedWith(await put(url, "{}", { "x-selfie-request": "a form" }), 403, "bad-request-kind");
    await refusedWith(await put(url, "{}", { "content-type": "text/plain" }), 403, "bad-request-kind");
    await refusedWith(await put(url, "x".repeat(SYNC_LIMITS.derivedBytes + 1)), 413, "derived-too-large");
    await refusedWith(await put(`/api/derived/${pair.current}/${pair.golden}/Diff_1`, "{}"), 400, "bad-request");
    await refusedWith(await put(`/api/derived/nope/${pair.golden}/${DIFF_TAG}`, "{}"), 400, "bad-image-hash");
    expect(await heldNow()).toEqual([]);

    // Never read here: whoever reads it checks it, and works it out again if it can't use it.
    const text = '{"differ":"from the future"}';
    expect(await (await put(url, text)).json()).toEqual({ stored: true });
    expect(await heldNow()).toEqual([{ ...pair, text }]);
    expect(readRecord(text)).toBeNull();
  });

  test("a different size has stats and a diff image", async () => {
    h.stories = [{ id: "a" }];
    await approveAll();
    h.stories = [{ id: "a", width: 10, height: 6 }];
    const [row] = (await viewOf((await review()).json.batchId)).rows;
    const url = `/api/diffs/${row.imageHash}/${row.goldenHash}`;
    expect(await (await get(url)).json()).toMatchObject({ current: { width: 10, height: 6 }, golden: { width: 8, height: 8 } });
    expect((await get(`${url}/image`)).status).toBe(200);
  });
});
