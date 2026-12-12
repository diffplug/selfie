import { readFile, rm, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { imageHashOf } from "selfie-store";
import { afterEach, beforeEach, expect, test } from "vitest";
import { openProject } from "../src/project.ts";
import { encodePng } from "../src/png.ts";
import { BLUE, createHarness, decodeImage, GREEN, solid, type Harness } from "./support.ts";

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.destroy(); });

test("the exact image on an unchanged story survives another approval and pruning the review", async () => {
  h.stories = [{ id: "button", patch: [2, 1, 3, 4, BLUE] }];
  const { json } = await h.cli("review");
  const [{ imageHash, current }] = json.differences;
  const original = await readFile(current);
  await h.cli("approve", json.batchId, "--all");
  expect((await h.cli("review")).json.differences).toEqual([]);
  h.stories = [{ id: "button", color: GREEN }];
  const changed = await h.cli("review");
  await h.cli("approve", changed.json.batchId, "--all");
  await rm(current);

  const exported = await h.cli("image", imageHash, "--box", "2,1,3,4");
  expect(exported.code).toBe(0);
  expect(exported.json).toMatchObject({ schemaVersion: 1, imageHash, width: 8, height: 8, crop: { x: 2, y: 1, width: 3, height: 4 } });
  expect(await readFile(exported.json.path)).toEqual(original);
  expect(await decodeImage(await readFile(exported.json.crop.path))).toEqual(solid(3, 4, BLUE));

  const other = await h.cli("image", imageHash);
  expect(other.json.crop).toBeNull();
  expect(other.json.path).not.toBe(exported.json.path);
  await utimes(path.dirname(exported.json.path), 1, 1);
  expect((await h.cli("image", imageHash, "--box", "7,7,1,1")).code).toBe(0);
  await expect(stat(exported.json.path)).rejects.toMatchObject({ code: "ENOENT" });
  await stat(other.json.path);
});

test("validates the hash, coordinates and dimensions before writing", async () => {
  h.stories = [{ id: "button" }];
  const hash = (await h.cli("review")).json.differences[0].imageHash;
  for (const bad of ["../image", hash.toUpperCase(), hash.slice(1)]) {
    expect(await h.cli("image", bad)).toMatchObject({ code: 2, json: { error: { code: "usage" } } });
  }
  for (const box of ["1,2,3", "1.2,0,3,4", "1,0,0,2", "0,2,3,7", "0,0,1e4,2", "0,0,999999999999999999,1", "0,-1,3,4", "0,0,4,4,5"]) {
    expect(await h.cli("image", hash, "--box", box)).toMatchObject({ code: 2, json: { error: { code: "usage" } } });
  }
  expect((await h.cli("image", "f".repeat(64))).json.error.code).toBe("missing-image");
});

test("refuses local pixels under the wrong hash", async () => {
  const project = await openProject({ cwd: h.repo, env: { SELFIE_HOME: h.home } });
  const hash = await imageHashOf(solid(4, 4, BLUE));
  try {
    await project.store.receiveImage(await encodePng(solid(4, 4, GREEN)), hash);
  } finally {
    project.close();
  }
  expect(await h.cli("image", hash)).toMatchObject({ code: 2, json: { error: { code: "corrupt-image" } } });
});
