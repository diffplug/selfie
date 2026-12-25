// The real binary as a separate process: what an agent sees on stdout, and its exit code.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createRepo, git } from "./support.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

let scratch: string;
let repo: string;
let home: string;

const selfie = (cwd: string, ...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [MAIN, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, SELFIE_HOME: home },
    // A command that keeps serving would otherwise hold this whole file, past any test's timeout.
    timeout: 20_000,
  });
  return { status, stdout, stderr };
};

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "selfie-binary-test-"));
  repo = await createRepo(scratch);
  home = path.join(scratch, "home");
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe("exit 2, with one JSON document saying why", () => {
  test.each([
    ["an unknown command", ["frobnicate"]],
    ["an unknown flag", ["review", "--nope"]],
    ["a stray argument", ["review", "extra"]],
    ["no batch", ["approve", "--all"]],
    ["no selection", ["approve", "7f0e6a2e-1234-4abc-8def-0123456789ab"]],
    ["a missing Storybook", ["review"]],
    ["a removed flag", ["review", "--human"]],
    ["a retired command", ["accept", "7f0e6a2e-1234-4abc-8def-0123456789ab"]],
    ["another retired command", ["find-baseline"]],
  ])("%s", (_, args) => {
    const { status, stdout, stderr } = selfie(repo, ...args);
    expect(status).toBe(2);
    const { error } = JSON.parse(stdout);
    expect(error.message).toBeTruthy();
    expect(error.code).toBeTruthy();
    expect(stderr).toContain("selfie:");
  });

  test("outside a Git repository", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "selfie-not-a-repo-"));
    try {
      for (const args of [["review"], ["approve", "x", "--all"]]) {
        const { status, stdout } = selfie(outside, ...args);
        expect(status).toBe(2);
        expect(JSON.parse(stdout).error.message).toBeTruthy();
      }
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

test("a build command's output goes to stderr, keeping stdout one document", () => {
  writeFileSync(path.join(repo, "selfie.config.json"), JSON.stringify({ storybookDir: "does-not-exist", buildCommand: "echo pollution-on-stdout; echo pollution-on-stderr >&2" }));
  const { status, stdout, stderr } = selfie(repo, "review", "--build");
  expect(status).toBe(2);
  expect(stdout).not.toContain("pollution");
  expect(JSON.parse(stdout).error.message).toContain("does-not-exist");
  expect(stderr).toContain("pollution-on-stdout");
  expect(stderr).toContain("pollution-on-stderr");
});

test("--help prints usage and exits 0", () => {
  const { status, stdout } = selfie(repo, "--help");
  expect(status).toBe(0);
  expect(stdout).toContain("npx selfie.dev <command>");
  expect(stdout).toMatch(/^  review .*\[--compact\]/m);
});

test("data lands under SELFIE_HOME only", async () => {
  // Any command that opens the store, which an unknown batch then stops.
  selfie(repo, "approve", "00000000-0000-4000-8000-000000000000");
  const entries = await readdir(home);
  expect(entries).toHaveLength(1);
  expect(await readdir(path.join(home, entries[0]!))).toContain("store.db");
});

test("one SIGTERM stops a command that never looks at it, such as a pull from a server that never answers", async () => {
  const silent = await createRepo(scratch, "silent");
  git(silent, "remote", "add", "origin", "https://github.com/diffplug/selfie.git");
  let asked!: () => void;
  const reached = new Promise<void>((resolve) => {
    asked = resolve;
  });
  const server = createServer(() => asked());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const child = spawn(process.execPath, [MAIN, "pull", "--remote", `http://127.0.0.1:${(server.address() as AddressInfo).port}`], {
    cwd: silent,
    env: { ...process.env, SELFIE_HOME: home },
  });
  try {
    await reached;
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    const ended = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve("still running"), 15_000))]);
    expect(ended).toEqual([null, "SIGTERM"]);
  } finally {
    child.kill("SIGKILL");
    server.closeAllConnections();
    server.close();
  }
});
