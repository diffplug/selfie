// The Storybook addon's preset and its server: docs/specs/storybook-addon.md.
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ADDON_CAPTURES, ADDON_TOKEN_HEADER } from "selfie-ui/addon";
import { openProject } from "../src/project.ts";
import { createAddon, mounted, startAddonServer, type Addon, type AddonServer } from "../src/storybook/server.ts";
import { managerHead, previewHead } from "../src/storybook/preset.ts";
import { encodePng } from "../src/png.ts";
import { createRepo } from "./support.ts";

const png = async () => new Uint8Array(await encodePng({ width: 2, height: 1, pixels: new Uint8Array([255, 0, 0, 0, 0, 255]) }));

let scratch: string;
let repo: { readonly root: string; readonly env: NodeJS.ProcessEnv };
let addon: Addon;
let server: AddonServer;
beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "selfie-addon-test-"));
  repo = { root: await createRepo(scratch), env: { SELFIE_HOME: path.join(scratch, "home") } };
  addon = await createAddon({ cwd: repo.root, env: repo.env });
  server = await startAddonServer(addon);
});
afterEach(async () => {
  await server.close();
  await rm(scratch, { recursive: true, force: true });
});

const ORIGIN = "http://localhost:6006";
const send = (body: string | Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) =>
  fetch(`${server.url}${ADDON_CAPTURES}`, { method: "POST", headers: { Origin: ORIGIN, [ADDON_TOKEN_HEADER]: addon.token, ...headers }, body });

test("keeps a capture from Storybook's page in the project's store, for selfie image", async () => {
  const response = await send(await png());
  expect(response.status).toBe(200);
  expect(response.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  const { imageHash } = (await response.json()) as { imageHash: string };
  const project = await openProject({ cwd: repo.root, env: repo.env });
  try {
    expect(await project.store.getPixels(imageHash)).not.toBeNull();
  } finally {
    project.close();
  }
});

test("refuses a capture with no token, from another site, or that isn't a PNG", async () => {
  expect((await send(await png(), { [ADDON_TOKEN_HEADER]: "wrong" })).status).toBe(403);
  const elsewhere = await send(await png(), { Origin: "https://example.com" });
  expect(elsewhere.status).toBe(403);
  expect(elsewhere.headers.get("access-control-allow-origin")).toBeNull();
  expect((await send("not a picture")).status).toBe(400);
  expect((await fetch(`${server.url}/store.db`)).status).toBe(404);
});

test("gives Storybook's page the script, the server, and where its notes belong", async () => {
  expect(addon.head(server.url)).toContain(`<script defer src="${server.url}/addon.js">`);
  expect(addon.head(server.url)).toContain(`name="selfie-folder" content="${path.basename(repo.root)}"`);
  for (const file of ["addon.js", "addon.css"]) expect((await fetch(`${server.url}/${file}`)).status).toBe(200);
});

test("answers on Storybook's own port, by any name it's reached by, and leaves it every other path", async () => {
  const handle = mounted(addon);
  const storybook = createServer((request, response) => handle(request, response, () => response.end("Storybook")));
  await new Promise<void>((resolve) => storybook.listen(0, "127.0.0.1", resolve));
  const at = `http://127.0.0.1:${(storybook.address() as AddressInfo).port}`;
  try {
    expect(await (await fetch(`${at}/index.json`)).text()).toBe("Storybook");
    expect((await fetch(`${at}/selfie-addon/addon.js`)).status).toBe(200);
    const keep = async (token: string) => fetch(`${at}/selfie-addon${ADDON_CAPTURES}`, { method: "POST", headers: { Origin: "http://my-mac.example:6007", [ADDON_TOKEN_HEADER]: token }, body: await png() });
    const kept = await keep(addon.token);
    expect(kept.status).toBe(200);
    expect(kept.headers.get("access-control-allow-origin")).toBeNull();
    expect((await keep("wrong")).status).toBe(403);
  } finally {
    storybook.close();
  }
});

test("adds nothing to a built Storybook, which is what Selfie renders", async () => {
  const options = { configType: "PRODUCTION", configDir: repo.root };
  expect(await managerHead("<b>", options)).toBe("<b>");
  expect(await previewHead(undefined, options)).toBe("");
});

test("leaves Storybook running, and says why, where the addon can't start", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const options = { configType: "DEVELOPMENT", configDir: path.parse(repo.root).root };
  expect(await managerHead("<b>", options)).toBe("<b>");
  expect(await previewHead("<i>", options)).toBe("<i>");
  expect(warn).toHaveBeenCalledOnce();
  warn.mockRestore();
});
