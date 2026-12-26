// What the review server's test files share. Importing this registers the hooks that give each test a
// new repository, project, and app.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { REQUEST_HEADER_VALUE } from "selfie-ui/app";
import { builtClient, createLocalApp } from "selfie-ui/local";
import { afterEach, beforeEach, expect } from "vitest";
import { openProject, type Project } from "../src/project.ts";
import { localReviewSource } from "../src/ui.ts";
import { createHarness, type Harness } from "./support.ts";

export const PORT = 4173;
export const HOST = `127.0.0.1:${PORT}`;
export const ORIGIN = `http://${HOST}`;
export const UNKNOWN_HASH = "0".repeat(64);
export const UNKNOWN_BATCH = "00000000-0000-4000-8000-000000000000";

export let h: Harness;
export let project: Project;
export let clientDir: string;
export let app: ReturnType<typeof createLocalApp>;

beforeEach(async () => {
  h = await createHarness();
  project = await openProject({ cwd: h.repo, env: { SELFIE_HOME: h.home } });
  clientDir = path.join(h.scratch, "client");
  await mkdir(path.join(clientDir, "assets"), { recursive: true });
  await writeFile(path.join(clientDir, "index.html"), "<!doctype html><html><head><title>the client</title></head></html>");
  await writeFile(path.join(clientDir, "assets", "a.js"), "export {};");
  await writeFile(path.join(h.scratch, "secret.txt"), "not for serving");
  app = createLocalApp({ source: localReviewSource(project), port: () => PORT, client: builtClient(clientDir) });
});
afterEach(async () => {
  project.close();
  await h.destroy();
});

export const review = (...flags: string[]) => h.cli("review", ...flags);

export const get = (url: string, headers: Record<string, string> = {}) => app.request(url, { headers: { host: HOST, ...headers } });

/** What the review page sends with every change. */
export const PAGE_HEADERS = { host: HOST, origin: ORIGIN, "content-type": "application/json", "x-selfie-request": REQUEST_HEADER_VALUE };

export const change = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(url, { method: "POST", body: typeof body === "string" || body instanceof Uint8Array ? (body as string | Uint8Array<ArrayBuffer>) : JSON.stringify(body), headers: { ...PAGE_HEADERS, ...headers } });

/** A body sent exactly as given, as a page sends a record it worked out. */
export const put = (url: string, body: string, headers: Record<string, string> = {}) => app.request(url, { method: "PUT", body, headers: { ...PAGE_HEADERS, ...headers } });

export const decideOn = (batchId: string, decision: string, renders: unknown) => change(`/api/batches/${batchId}/decisions`, { decision, renders });
export const viewOf = async (batchId: string) => (await (await get(`/api/batches/${batchId}`)).json()) as any;

export async function refusedWith(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
}

/** Reviews and approves all, through the page, so `h.stories` are what a later batch compares with. */
export async function approveAll() {
  const { json } = await review();
  const view = await viewOf(json.batchId);
  const targets = view.rows.map(({ story, imageHash }: any) => ({ story, imageHash }));
  expect((await decideOn(json.batchId, "approved", targets)).status).toBe(200);
  return json.batchId as string;
}
