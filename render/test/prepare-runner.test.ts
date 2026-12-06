import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { defineEnvironment, type ContainerRunner } from "../src/environment.ts";
import { MANIFEST_FILE } from "../src/manifest.ts";
import { render } from "../src/render.ts";
import { prepareRunner } from "../src/runners.ts";
import { RenderError } from "../src/storybook.ts";

const runner = defineEnvironment().runner as ContainerRunner;

// A stand-in for the Docker CLI: `local` is the platform of the image on disk (empty if absent), and
// `pulled` is what a pull leaves there, unless there's a `stuck`, and then a pull doesn't end. Like
// Docker 28, it has no `image inspect --platform`.
const FAKE_DOCKER = `#!/bin/sh
echo "$*" >> "$FAKE_DIR/calls"
LOCAL=$(cat "$FAKE_DIR/local")
case "$1 $2" in
  "version --format") echo 29.0.0 ;;
  "pull --platform")
    [ -e "$FAKE_DIR/stuck" ] && exec sleep 30
    cat "$FAKE_DIR/pulled" > "$FAKE_DIR/local"
    ;;
  "image inspect")
    [ "$3" = "--platform" ] && { echo "unknown flag: --platform" >&2; exit 125; }
    [ -n "$LOCAL" ] || { echo "No such image" >&2; exit 1; }
    echo "$LOCAL"
    ;;
  *) echo "unexpected: $*" >&2; exit 2 ;;
esac
`;

describe("prepareRunner with a container", () => {
  let dir: string;
  const savedPath = process.env["PATH"];

  const fake = async (options: { local: string; pulled?: string; stuck?: true }) => {
    await writeFile(path.join(dir, "local"), options.local);
    await writeFile(path.join(dir, "pulled"), options.pulled ?? options.local);
    if (options.stuck) await writeFile(path.join(dir, "stuck"), "");
  };
  const calls = async () => (await readFile(path.join(dir, "calls"), "utf8")).trimEnd().split("\n");
  const pulls = async () => (await calls()).filter((call) => call.startsWith("pull "));

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "selfie-fake-docker-"));
    await writeFile(path.join(dir, "docker"), FAKE_DOCKER);
    await chmod(path.join(dir, "docker"), 0o755);
    process.env["PATH"] = `${dir}${path.delimiter}${savedPath}`;
    process.env["FAKE_DIR"] = dir;
  });

  afterEach(async () => {
    process.env["PATH"] = savedPath;
    delete process.env["FAKE_DIR"];
    await rm(dir, { recursive: true, force: true });
  });

  test("uses an image on the declared platform without pulling", async () => {
    await fake({ local: runner.platform });
    await prepareRunner(runner);
    expect(await pulls()).toEqual([]);
  });

  test("pulls an absent image once", async () => {
    await fake({ local: "", pulled: runner.platform });
    await prepareRunner(runner);
    expect(await pulls()).toHaveLength(1);
  });

  test("refuses a digest that is for another platform", async () => {
    await fake({ local: "linux/amd64" });
    const refused = prepareRunner(runner);
    await expect(refused).rejects.toBeInstanceOf(RenderError);
    await expect(refused).rejects.toThrow("The image is for linux/amd64.");
  });

  test("an abort during a pull stops it, and leaves the previous output alone", async () => {
    await fake({ local: "", stuck: true });
    const outDir = path.join(dir, "out");
    await mkdir(path.join(outDir, "stories"), { recursive: true });
    await writeFile(path.join(outDir, MANIFEST_FILE), "{}");
    await writeFile(path.join(outDir, "stories", "old.png"), "");
    const abort = new AbortController();
    const rendering = render({
      storybookDir: fileURLToPath(new URL("./fixtures/storybook", import.meta.url)),
      outDir,
      signal: abort.signal,
      log: () => {},
    });
    await expect.poll(pulls, { timeout: 30_000 }).toHaveLength(1);
    abort.abort();
    await expect(rendering).rejects.toBeInstanceOf(RenderError);
    await expect(rendering).rejects.toThrow("Render aborted.");
    expect((await calls()).at(-1)).toMatch(/^pull /);
    expect((await readdir(outDir, { recursive: true })).sort()).toEqual([MANIFEST_FILE, "stories", "stories/old.png"]);
  });
});
