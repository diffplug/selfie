import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type ContainerRunner, currentNativeRunner, type RenderEnvironment } from "./environment.ts";
import { RenderError } from "./storybook.ts";
import { MAX_TIMER_MS, type WorkerEvent, type WorkerJob, type WorkerRuntime, type WorkerStoryResult } from "./worker/protocol.ts";

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
// `worker.ts` from source, and `worker.js` as published: `docs/specs/cli.md` -> Package.
const WORKER = `worker${path.extname(fileURLToPath(import.meta.url))}`;
const PLAYWRIGHT_ROOT = path.dirname(createRequire(import.meta.url).resolve("playwright-core/package.json"));
const NODE_ARGS = ["--disable-warning=ExperimentalWarning"];

const CONTAINER_ROOT = "/selfie";
const CONTAINER_BUILD = `${CONTAINER_ROOT}/build`;
const CONTAINER_OUT = `${CONTAINER_ROOT}/out`;

const DOCKER_QUERY_TIMEOUT_MS = 15_000;
const PULL_BUDGET_MS = 15 * 60_000;
const ACTIONS_FIRST_PULL_MS = 3 * 60_000;
const RETRY_DELAY_MS = 1_000;
const KILL_GRACE_MS = 5_000;

class DockerTimeout extends Error {}

function docker(args: string[], timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("docker", args, { timeout: timeoutMs, killSignal: "SIGKILL", signal }, (error, stdout, stderr) => {
      if (error?.killed && error.signal === "SIGKILL" && !signal?.aborted)
        reject(new DockerTimeout(`docker ${args[0]} timed out after ${timeoutMs / 1000}s`));
      else if (error) reject(new Error(stderr.trim() || error.message));
      else resolve(stdout);
    });
  });
}

// Docker reports registry errors on stderr with the same exit code for a
// connection reset, missing manifest or bad credentials. Retry only known transients.
function transientPullError(error: unknown): boolean {
  if (error instanceof DockerTimeout) return true;
  if (!(error instanceof Error)) return false;
  return (
    /i\/o timeout|TLS handshake timeout|context deadline exceeded|connection reset by peer|unexpected EOF/i.test(error.message) ||
    /(?:status(?: code)?[: ]+|HTTP\/\S+ )(?:429|50[0234])\b/i.test(error.message)
  );
}

async function pull(runner: ContainerRunner, signal?: AbortSignal, log?: (line: string) => void): Promise<void> {
  const args = ["pull", "--platform", runner.platform, runner.image];
  // A stalled pull on an Actions runner can take the whole job. Elsewhere
  // let a slow cold pull finish, since Docker may discard a partial layer.
  const first = process.env.GITHUB_ACTIONS === "true" ? ACTIONS_FIRST_PULL_MS : PULL_BUDGET_MS;
  const deadline = performance.now() + PULL_BUDGET_MS;
  try {
    await docker(args, first, signal);
  } catch (error) {
    if (signal?.aborted || !transientPullError(error)) throw error;
    if (deadline - performance.now() <= RETRY_DELAY_MS) throw error;
    log?.("Docker image pull stalled or failed temporarily. Retrying once.");
    await delay(RETRY_DELAY_MS, undefined, { signal });
    // execFile treats a zero timeout as unbounded.
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) throw error;
    await docker(args, remaining, signal);
  }
}

/** Throws unless the image is here, on the declared platform. Never pulls. */
export async function checkImage(runner: ContainerRunner, signal?: AbortSignal): Promise<void> {
  // Not `image inspect --platform`: Docker 28 has no such flag, and where it exists it exits 0
  // for a platform with no content. Without it, a multi-platform digest answers for the host.
  const format = "{{.Os}}/{{.Architecture}}";
  const found = (
    await docker(["image", "inspect", "--format", format, runner.image], DOCKER_QUERY_TIMEOUT_MS, signal)
  ).trim();
  if (found !== runner.platform) throw new Error(`The image is for ${found}. Use the digest for ${runner.platform}.`);
}

/**
 * Checks a runner can run here, before anything else depends on it. A native environment
 * must have been recorded on this machine. A container needs Docker, and the image on the
 * declared platform, which is pulled if absent and works offline after that. An abort
 * stops whichever Docker command is running, and the caller reports it, since what this throws
 * by then may say anything. For a container, resolves to the platform Docker itself runs, like
 * `linux/amd64`, when Docker reports one, so a worker that won't start under emulation can say so.
 */
export async function prepareRunner(
  runner: RenderEnvironment["runner"],
  signal?: AbortSignal,
  log?: (line: string) => void,
): Promise<string | undefined> {
  if (runner.kind === "native") {
    const here = currentNativeRunner();
    const { os, osRelease, arch } = runner;
    if (os !== here.os || osRelease !== here.osRelease || arch !== here.arch) {
      throw new RenderError(
        `This native environment records ${os} ${osRelease} ${arch}, but this machine is ${here.os} ${here.osRelease} ${here.arch}.`,
      );
    }
    return undefined;
  }

  // The platform is best effort: a Docker-compatible CLI like Podman has no `.Server.Arch`, and
  // then only `.Server.Version` decides whether Docker is there.
  const dockerPlatform = await docker(
    ["version", "--format", "{{.Server.Os}}/{{.Server.Arch}}"],
    DOCKER_QUERY_TIMEOUT_MS,
    signal,
  ).then(
    (out) => out.trim() || undefined,
    () =>
      docker(["version", "--format", "{{.Server.Version}}"], DOCKER_QUERY_TIMEOUT_MS, signal).then(
        () => undefined,
        (error: Error) => {
          throw new RenderError(`Docker is unavailable: ${error.message}`);
        },
      ),
  );
  const inspect = () => checkImage(runner, signal);
  await inspect()
    .catch(async () => {
      await pull(runner, signal, log);
      await inspect();
    })
    .catch((error: Error) => {
      throw new RenderError(`Can't get ${runner.image} for ${runner.platform}: ${error.message}`);
    });
  return dockerPlatform;
}

/**
 * Why a container worker didn't start, when its image's platform isn't the one Docker runs. Docker
 * then emulates it, and Chromium can crash before its first page. Only the first line of the
 * cause is kept, since the browser's own logs say nothing about the platform.
 */
function emulatedStartError(runner: ContainerRunner, dockerPlatform: string, cause: string): string {
  return [
    `The container worker didn't start: ${cause.trim().split("\n")[0]}`,
    `The image is for ${runner.platform}, but Docker here runs ${dockerPlatform}, so the image ran under emulation, where the browser may not start.`,
    `Render with --native, or set the environment's runner in selfie.config.json to a ${dockerPlatform} image digest and "platform": "${dockerPlatform}". Either gives a different environment ID.`,
  ].join("\n");
}

/** Everything `docker run` gets: no network, no capabilities, no host environment, one writable directory. */
export function containerArgs(
  runner: ContainerRunner,
  containerName: string,
  buildDir: string,
  outDir: string,
): string[] {
  // --mount rather than -v, since -v splits on the colons a path may hold. --mount parses as
  // CSV, so a comma in a path needs quoting.
  const source = (dir: string) => (dir.includes(",") ? `"src=${dir.replaceAll('"', '""')}"` : `src=${dir}`);
  const readOnly = (dir: string, target: string) => [
    "--mount",
    `type=bind,${source(dir)},dst=${target},readonly`,
  ];
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  return [
    "run",
    "--rm",
    "--init",
    "--interactive",
    "--name",
    containerName,
    "--label",
    "selfie-render",
    "--pull=never",
    "--platform",
    runner.platform,
    "--network=none",
    "--read-only",
    "--tmpfs",
    "/tmp",
    "--shm-size=2g",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    ...(uid === undefined || gid === undefined ? [] : ["--user", `${uid}:${gid}`]),
    "--env",
    "HOME=/tmp",
    ...readOnly(buildDir, CONTAINER_BUILD),
    ...readOnly(path.join(PACKAGE_ROOT, "src", "worker"), `${CONTAINER_ROOT}/src/worker`),
    ...readOnly(path.join(PACKAGE_ROOT, "package.json"), `${CONTAINER_ROOT}/package.json`),
    ...readOnly(PLAYWRIGHT_ROOT, `${CONTAINER_ROOT}/node_modules/playwright-core`),
    "--mount",
    `type=bind,${source(outDir)},dst=${CONTAINER_OUT}`,
    runner.image,
    "node",
    ...NODE_ARGS,
    `${CONTAINER_ROOT}/src/worker/${WORKER}`,
  ];
}

export interface WorkerOutcome {
  runtime: WorkerRuntime;
  results: Map<string, WorkerStoryResult>;
  /** Why the worker stopped before reporting every story, if it did. */
  crash: string | null;
}

export interface WorkerRun {
  runner: RenderEnvironment["runner"];
  /** Everything but the runner-specific paths. */
  job: Omit<WorkerJob, "buildDir" | "outDir">;
  buildDir: string;
  outDir: string;
  /** What `prepareRunner` resolved to: the platform Docker runs, for a container. */
  dockerPlatform?: string | undefined;
  signal: AbortSignal | undefined;
  onStarted: () => void;
  onStory: (result: WorkerStoryResult) => void;
}

/**
 * Runs one worker to its end. Throws a `RenderError` if it never got as far as a browser,
 * since then no story was attempted. After that, a crash is reported in the outcome.
 */
export function runWorker(run: WorkerRun): Promise<WorkerOutcome> {
  const { runner } = run;
  const containerName = `selfie-render-${randomUUID()}`;
  const child =
    runner.kind === "container"
      ? spawn("docker", containerArgs(runner, containerName, run.buildDir, run.outDir), { stdio: "pipe" })
      : spawn(process.execPath, [...NODE_ARGS, path.join(PACKAGE_ROOT, "src", "worker", WORKER)], {
          stdio: "pipe",
        });
  const job: WorkerJob =
    runner.kind === "container"
      ? { ...run.job, buildDir: CONTAINER_BUILD, outDir: CONTAINER_OUT }
      : { ...run.job, buildDir: run.buildDir, outDir: run.outDir };

  // `rm --force` rather than `kill`, since `--rm` never removes a container that was
  // created but not yet started, which is what an early abort can leave behind.
  const removeContainer = async () => {
    if (runner.kind === "container") await docker(["rm", "--force", containerName], DOCKER_QUERY_TIMEOUT_MS).catch(() => {});
  };
  let stopped = false;
  const stop = () => {
    stopped = true;
    void removeContainer();
    // SIGTERM first, so a native worker exits on its own, which closes its browser and removes its profile.
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS).unref();
  };

  return new Promise<WorkerOutcome>((resolve, reject) => {
    const results = new Map<string, WorkerStoryResult>();
    let runtime: WorkerRuntime | undefined;
    let done = false;
    let fatal: string | undefined;
    let stderrTail = "";

    // The worker's own deadline is what fires. This one covers a worker that can't.
    const watchdog = setTimeout(
      () => {
        fatal = `worker passed its ${job.runTimeoutMs}ms run timeout`;
        stop();
      },
      Math.min(MAX_TIMER_MS, job.runTimeoutMs + 2 * KILL_GRACE_MS),
    );
    run.signal?.addEventListener("abort", stop, { once: true });
    if (run.signal?.aborted) stop();

    createInterface({ input: child.stdout }).on("line", (line) => {
      let event: WorkerEvent;
      try {
        event = JSON.parse(line) as WorkerEvent;
      } catch {
        return;
      }
      if (event.type === "ready") {
        runtime = event.runtime;
      } else if (event.type === "started") {
        run.onStarted();
      } else if (event.type === "story") {
        results.set(event.result.id, event.result);
        run.onStory(event.result);
      } else if (event.type === "fatal") {
        fatal = event.message;
      } else {
        done = true;
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-2000);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(job));

    const finish = (exit: string) => {
      clearTimeout(watchdog);
      run.signal?.removeEventListener("abort", stop);
      if (run.signal?.aborted) return reject(new RenderError("Render aborted."));
      if (runtime === undefined || (fatal !== undefined && results.size === 0 && !done)) {
        if (runner.kind === "container" && run.dockerPlatform && run.dockerPlatform !== runner.platform)
          return reject(new RenderError(emulatedStartError(runner, run.dockerPlatform, fatal ?? exit)));
        return reject(
          new RenderError(
            `The ${runner.kind} worker didn't start: ${fatal ?? exit}${stderrTail ? `\n${stderrTail.trim()}` : ""}`,
          ),
        );
      }
      resolve({
        runtime,
        results,
        crash: done ? null : `${fatal ?? exit}${stderrTail ? `: ${stderrTail.trim()}` : ""}`,
      });
    };
    child.once("error", (error) => finish(error.message));
    child.once("close", async (code, signal) => {
      // Again once the client is gone, in case it created the container after the first try.
      if (stopped) await removeContainer();
      finish(`worker exited with ${signal ?? `code ${code}`}`);
    });
  });
}
