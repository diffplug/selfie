// Checks the site against a running server. By default it starts `wrangler pages dev`.
// After a deploy, point it at the real thing: BASE_URL=https://selfie.dev pnpm test
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { build } from "vite";

const LIB = "https://lib.selfie.dev";
const GO = "https://github.com/diffplug/selfie-lib/issues/85";
const JS = "https://github.com/diffplug/selfie-lib/issues/84";
const NOTICE =
  /Looking for the JVM\/Python snapshot testing library \(<code>expectSelfie<\/code>, <code>expect_selfie<\/code>\)\? It moved to <a href="https:\/\/github\.com\/diffplug\/selfie-lib">diffplug\/selfie-lib<\/a>, with docs at <a href="https:\/\/lib\.selfie\.dev">lib\.selfie\.dev<\/a>\./;

const REDIRECTS = {
  "/jvm": `${LIB}/jvm`,
  "/jvm/kotest": `${LIB}/jvm/kotest`, // error messages in released jars link here
  "/jvm/get-started": `${LIB}/jvm/get-started`,
  "/jvm/deeply/nested/page": `${LIB}/jvm/deeply/nested/page`,
  "/py": `${LIB}/py`,
  "/py/get-started": `${LIB}/py/get-started`,
  "/demo-gif": `${LIB}/demo-gif`,
  "/demo-gif/": `${LIB}/demo-gif`,
  "/go": GO,
  "/go/anything": GO,
  "/other-platforms": GO,
  "/other-platforms/anything": GO,
  "/js": JS,
  "/js/anything": JS,
};

let base = process.env.BASE_URL;
let server;
let output;

before(async () => {
  output = mkdtempSync(join(tmpdir(), "selfie-site-"));
  await build({ build: { outDir: output, emptyOutDir: false }, logLevel: "warn" });
  if (base) return;
  const port = 8799;
  base = `http://127.0.0.1:${port}`;
  server = spawn("pnpm", ["exec", "wrangler", "pages", "dev", output, "--port", String(port)], {
    stdio: "ignore",
    detached: true,
  });
  for (let i = 0; i < 120; i++) {
    try {
      await fetch(base);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error("wrangler pages dev did not start");
});

after(() => {
  if (server) process.kill(-server.pid);
  if (output) rmSync(output, { recursive: true, force: true });
});

const get = (path) => fetch(base + path, { redirect: "manual" });

test("each page serves the fingerprinted CSS and JavaScript from the build", async () => {
  for (const path of ["/", "/welcome", "/no-such-page"]) {
    const html = await (await get(path)).text();
    const assets = [...html.matchAll(/(?:href|src)="([^"]+\.(?:css|js)(?:\?[^"]*)?)"/g)].map(([, file]) => file);
    assert.ok(assets.some((file) => file.endsWith(".css")), path);
    if (path === "/") assert.ok(assets.some((file) => file.endsWith(".js")), path);
    for (const file of assets) {
      assert.match(file, /^\/assets\/[\w.-]+-[\w-]{8}\.(css|js)$/);
      const response = await get(file);
      assert.equal(response.status, 200, file);
      assert.ok(readFileSync(join(output, file)).equals(Buffer.from(await response.arrayBuffer())), file);
    }
  }
});

for (const [path, target] of Object.entries(REDIRECTS)) {
  test(`${path} is a 301 to ${target}`, async () => {
    const res = await get(path);
    assert.equal(res.status, 301);
    assert.equal(res.headers.get("location"), target);
  });
}

test("the home page sends each audience to the right place", async () => {
  const res = await get("/");
  assert.equal(res.status, 200);
  const html = await res.text();
  for (const href of [
    "https://lib.selfie.dev",
    "https://github.com/diffplug/selfie",
    "https://youtu.be/8B3-v4DTwfU",
  ]) {
    assert.ok(html.includes(`href="${href}"`), `missing link to ${href}`);
  }
  assert.match(html, NOTICE);
});

test("the home page asks for the beta, where the shutter and the cloud's #join land", async () => {
  const html = await (await get("/")).text();
  assert.ok(html.includes('id="join"'), "the cloud sends people it signed out to #join");
  assert.ok(html.includes('href="mailto:support@selfie.dev'), "missing the beta ask's email");
  assert.ok(html.includes('href="#join"'), "the shutter should lead to the beta ask");
  assert.ok(!html.includes("nedshed.dev"), "nedshed.dev should no longer be linked");
});

test("every section heading on the home page links to itself", async () => {
  const html = await (await get("/")).text();
  const headings = [...html.matchAll(/<h2([^>]*)>(.*?)<\/h2>/gs)];
  assert.ok(headings.length >= 4, "expected the home page's section headings");
  for (const [, attrs, inner] of headings) {
    const id = attrs.match(/id="([^"]+)"/)?.[1];
    assert.ok(id, `heading without an id: ${inner}`);
    assert.ok(inner.includes(`href="#${id}"`), `heading #${id} should link to itself`);
    // A word joiner holds the link to the heading's last word, so it never wraps onto a line of its own.
    assert.match(inner, /(?:&#8288;|\u2060)<a class="hash"/, `heading #${id}'s link should follow a word joiner`);
  }
});

test("the welcome page that MailerLite's confirm link lands on exists", async () => {
  const res = await get("/welcome");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /on<\/em> the list/);
  assert.match(html, /name="robots" content="noindex"/);
});

test("an unknown path is a real 404 that points to the library", async () => {
  const res = await get("/no-such-page");
  assert.equal(res.status, 404);
  assert.match(await res.text(), NOTICE);
});

test("everything the home page loads from this site exists", async () => {
  const html = await (await get("/")).text();
  const [, stylesheet] = html.match(/<link rel="stylesheet"[^>]*href="([^"]+)"/);
  const css = await (await get(stylesheet)).text();
  const local = (path) => (path.startsWith("/") ? path : `/${path}`);
  const paths = [
    ...html.matchAll(/(?:src|href|srcset)="(?!https?:|\/\/|#|mailto:)([^"]+)"/g),
    ...html.matchAll(/content="https:\/\/selfie\.dev(\/[^"]+\.png)"/g),
  ].map((match) => local(match[1]));
  for (const [, file] of css.matchAll(/url\(["']?([^)"']+)["']?\)/g)) {
    const url = new URL(file, new URL(stylesheet, base));
    if (url.origin === new URL(base).origin) paths.push(url.pathname);
  }
  assert.ok(paths.length > 5);
  for (const path of new Set(paths)) {
    assert.equal((await get(path)).status, 200, path);
  }
});
