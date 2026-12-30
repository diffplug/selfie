import type { ExecFileException, ExecFileOptions } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { defineEnvironment, type ContainerRunner } from "../src/environment.ts";
import { MANIFEST_FILE } from "../src/manifest.ts";
import { render } from "../src/render.ts";
import { checkImage, prepareRunner } from "../src/runners.ts";
import { RenderError } from "../src/storybook.ts";
import type { WorkerJob } from "../src/worker/protocol.ts";

const runner = defineEnvironment().runner as ContainerRunner;

// Exercise Node's real timeout and kill signal without waiting minutes for the fake pull.
let pullTimeouts: number[] | undefined;
vi.mock(import("node:child_process"), async (importOriginal) => {
  const cp = await importOriginal();
  const execFile = (
    file: string,
    args: string[],
    options: ExecFileOptions,
    callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
  ) => {
    if (pullTimeouts && file === "docker" && args[0] === "pull") {
      pullTimeouts.push(options.timeout!);
      if (options.timeout === 180_000) options = { ...options, timeout: 5_000 };
    }
    return cp.execFile(file, args, { ...options, encoding: "utf8" }, callback);
  };
  return { ...cp, execFile: execFile as typeof cp.execFile };
});

// A stand-in for the Docker CLI: `local` is the platform of the image on disk (empty if absent), and
// `pulled` is what a pull leaves there, unless there's a `stuck`, and then a pull doesn't end. A
// `stall-once` makes only the next pull hang, an `error` fails only the next pull with its text, and
// an `again` fails every pull with its text. Like Docker 28, it has no `image inspect --platform`.
// Docker itself runs `server`, the image's platform unless there's one, and `none` stands for a CLI
// like Podman's that can't report it. A worker it runs keeps its job and never answers, unless
// there's a `fatal`, and then it reports that and exits, as a browser that won't launch does.
const FAKE_DOCKER = `#!/bin/sh
echo "$*" >> "$FAKE_DIR/calls"
LOCAL=$(cat "$FAKE_DIR/local")
case "$1 $2" in
  "version --format")
    if [ "$3" = "{{.Server.Version}}" ]; then echo 29.0.0
    elif [ "$(cat "$FAKE_DIR/server" 2>/dev/null)" = none ]; then echo "template: can't evaluate field Arch" >&2; exit 125
    elif [ -e "$FAKE_DIR/server" ]; then cat "$FAKE_DIR/server"; else echo linux/arm64; fi
    ;;
  "run --rm")
    if [ -e "$FAKE_DIR/fatal" ]; then
      cat > /dev/null
      printf '{"type":"fatal","message":"%s"}\n' "$(cat "$FAKE_DIR/fatal")"
      echo "qemu: uncaught target signal 5 (Trace/breakpoint trap) - core dumped" >&2
      exit 1
    fi
    cat > "$FAKE_DIR/job.part" && mv "$FAKE_DIR/job.part" "$FAKE_DIR/job"
    exec sleep 30
    ;;
  "pull --platform")
    [ -e "$FAKE_DIR/stuck" ] && exec sleep 30
    if [ -e "$FAKE_DIR/stall-once" ]; then
      rm "$FAKE_DIR/stall-once"
      exec sleep 30
    fi
    if [ -e "$FAKE_DIR/error" ]; then
      cat "$FAKE_DIR/error" >&2
      rm "$FAKE_DIR/error"
      exit 1
    fi
    [ -e "$FAKE_DIR/again" ] && { cat "$FAKE_DIR/again" >&2; exit 1; }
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

  const fake = async (options: { local: string; pulled?: string; stuck?: true; server?: string }) => {
    await writeFile(path.join(dir, "local"), options.local);
    if (options.server) await writeFile(path.join(dir, "server"), options.server);
    await writeFile(path.join(dir, "pulled"), options.pulled ?? options.local);
    if (options.stuck) await writeFile(path.join(dir, "stuck"), "");
  };
  const calls = async () => (await readFile(path.join(dir, "calls"), "utf8")).trimEnd().split("\n");
  const pulls = async () => (await calls()).filter((call) => call.startsWith("pull "));

  beforeEach(async () => {
    pullTimeouts = undefined;
    dir = await mkdtemp(path.join(tmpdir(), "selfie-fake-docker-"));
    await writeFile(path.join(dir, "docker"), FAKE_DOCKER);
    await chmod(path.join(dir, "docker"), 0o755);
    process.env["PATH"] = `${dir}${path.delimiter}${savedPath}`;
    process.env["FAKE_DIR"] = dir;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    process.env["PATH"] = savedPath;
    delete process.env["FAKE_DIR"];
    await rm(dir, { recursive: true, force: true });
  });

  test("uses an image on the declared platform without pulling", async () => {
    await fake({ local: runner.platform });
    await prepareRunner(runner);
    expect(await pulls()).toEqual([]);
  });

  test("checkImage finds an image on the declared platform, on a Docker with no `image inspect --platform`", async () => {
    await fake({ local: runner.platform });
    await checkImage(runner);
    expect(await pulls()).toEqual([]);
  });

  test("checkImage refuses an absent image, or one for another platform, without pulling", async () => {
    await fake({ local: "", pulled: runner.platform });
    await expect(checkImage(runner)).rejects.toThrow("No such image");
    await fake({ local: "linux/amd64" });
    await expect(checkImage(runner)).rejects.toThrow("The image is for linux/amd64.");
    expect(await pulls()).toEqual([]);
  });

  test("pulls an absent image once", async () => {
    await fake({ local: "", pulled: runner.platform });
    await prepareRunner(runner);
    expect(await pulls()).toHaveLength(1);
  });

  test("gives a cold pull outside GitHub Actions the full budget", async () => {
    vi.stubEnv("GITHUB_ACTIONS", undefined);
    pullTimeouts = [];
    await fake({ local: "", pulled: runner.platform });
    await prepareRunner(runner);
    expect(pullTimeouts).toEqual([900_000]);
  });

  test("on GitHub Actions retries a stalled pull with the same digest and platform within the budget", async () => {
    vi.stubEnv("GITHUB_ACTIONS", "true");
    pullTimeouts = [];
    await fake({ local: "", pulled: runner.platform });
    await writeFile(path.join(dir, "stall-once"), "");
    await prepareRunner(runner);
    expect(pullTimeouts[0]).toBe(180_000);
    expect(pullTimeouts[1]).toBeGreaterThan(180_000);
    expect(pullTimeouts[1]).toBeLessThan(900_000 - 5_000);
    const pull = `pull --platform ${runner.platform} ${runner.image}`;
    expect(await pulls()).toEqual([pull, pull]);
    expect((await calls()).at(-1)).toMatch(/^image inspect /);
  });

  test("checks the platform even after recovering from a connection reset", async () => {
    await fake({ local: "", pulled: "linux/amd64" });
    await writeFile(path.join(dir, "error"), "failed to copy: read tcp: connection reset by peer");
    await expect(prepareRunner(runner)).rejects.toThrow("The image is for linux/amd64.");
    expect(await pulls()).toHaveLength(2);
  });

  test("reports the second transient failure without a third attempt", async () => {
    await fake({ local: "" });
    await writeFile(path.join(dir, "error"), "unexpected status code: 503 Service Unavailable");
    await writeFile(path.join(dir, "again"), "TLS handshake timeout");
    await expect(prepareRunner(runner)).rejects.toThrow("TLS handshake timeout");
    expect(await pulls()).toHaveLength(2);
  });

  test.each(["manifest unknown", "denied: unauthorized", "no space left on device"])("does not retry %s", async (message) => {
    await fake({ local: "" });
    await writeFile(path.join(dir, "error"), message);
    await expect(prepareRunner(runner)).rejects.toThrow(message);
    expect(await pulls()).toHaveLength(1);
  });

  test("an abort before the retry stops the pull", async () => {
    await fake({ local: "" });
    await writeFile(path.join(dir, "error"), "unexpected EOF");
    const abort = new AbortController();
    await expect(prepareRunner(runner, abort.signal, () => abort.abort())).rejects.toThrow(/aborted/i);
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

  test("a run longer than a timer can hold keeps waiting, under a deadline a timer can hold", async () => {
    await fake({ local: runner.platform });
    const abort = new AbortController();
    const rendering = render({
      storybookDir: fileURLToPath(new URL("./fixtures/storybook", import.meta.url)),
      outDir: path.join(dir, "out"),
      storyTimeoutMs: 1_000_000_000,
      concurrency: 1,
      signal: abort.signal,
      log: () => {},
    });
    const outcome = await Promise.race([
      rendering.then(() => "finished", String),
      new Promise((resolve) => setTimeout(resolve, 500, "still running")),
    ]);
    expect(outcome).toBe("still running");
    const sent = () => readFile(path.join(dir, "job"), "utf8").then((json) => (JSON.parse(json) as WorkerJob).runTimeoutMs, () => undefined);
    await expect.poll(sent, { timeout: 30_000 }).toBeLessThan(2 ** 31);
    abort.abort();
    await expect(rendering).rejects.toThrow("Render aborted.");
  });

  const startFailure = async (server: string) => {
    await fake({ local: runner.platform, server });
    await writeFile(path.join(dir, "fatal"), "browser.newContext: Target page, context or browser has been closed");
    return render({
      storybookDir: fileURLToPath(new URL("./fixtures/storybook", import.meta.url)),
      outDir: path.join(dir, "out"),
      log: () => {},
    }).then(
      () => expect.unreachable(),
      (error: unknown) => {
        expect(error).toBeInstanceOf(RenderError);
        return (error as Error).message;
      },
    );
  };

  test("a worker that doesn't start under emulation names the platforms and the ways around it", async () => {
    const message = await startFailure("linux/amd64");
    expect(message).toContain("browser.newContext: Target page, context or browser has been closed");
    expect(message).toContain(`The image is for ${runner.platform}, but Docker here runs linux/amd64`);
    expect(message).toContain("--native");
    expect(message).not.toContain("qemu:");
  });

  test("a Docker that can't report its platform passes the check, and keeps a start failure's logs", async () => {
    const message = await startFailure("none");
    expect(message).toContain("The container worker didn't start");
    expect(message).toContain("qemu:");
    expect(message).not.toContain("emulation");
  });

  test("a worker that doesn't start on its own platform keeps its logs", async () => {
    const message = await startFailure(runner.platform);
    expect(message).toContain("The container worker didn't start");
    expect(message).toContain("qemu:");
    expect(message).not.toContain("emulation");
  });
});
