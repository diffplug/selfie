import { readFile } from "node:fs/promises";
import path from "node:path";
import { checkTimings, defineEnvironment, EnvironmentError, environmentId, type EnvironmentOverrides, type RenderEnvironment } from "selfie-render";
import { SELFIE } from "selfie-ui/command";
import { SelfieError } from "./errors.ts";
import type { Repo } from "./git.ts";
import { resolveInsideWithoutSymlinks } from "./paths.ts";

/** At the Git top level. It's the only place a project configures Selfie. */
const CONFIG_FILE = "selfie.config.json";
const EXAMPLE_CONFIG = { storybookDir: "storybook-static", buildCommand: "npm run build-storybook" };
const KNOWN_KEYS = new Set(["environment", "initScript", "storybookDir", "buildCommand", "hunkMergeDistance", "settleMs", "storyTimeoutMs"]);

interface ProjectConfig {
  readonly environment?: EnvironmentOverrides;
  /** A file path, inside the Git top level. */
  readonly initScript?: string;
  /** A directory path, inside the Git top level. */
  readonly storybookDir: string;
  readonly buildCommand: string;
  readonly settleMs?: number;
  readonly storyTimeoutMs?: number;
  /** In CSS pixels. Only groups what's shown. */
  readonly hunkMergeDistance?: number;
}

/**
 * The file, its shape, its required keys, and `hunkMergeDistance`, which every reader refuses alike, so a
 * render can't record what no review can show. What a render setting means is for whoever resolves it.
 */
async function loadConfig(repo: Repo): Promise<ProjectConfig> {
  const file = path.join(repo.root, CONFIG_FILE);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new SelfieError("bad-config", `Can't read ${file}: ${(error as Error).message}`);
    throw new SelfieError("no-config", `There's no ${CONFIG_FILE} at ${repo.root}. Write one that says where this project's built Storybook is and how to build it, such as ${JSON.stringify(EXAMPLE_CONFIG)}, or have a coding agent follow ${SELFIE} skill quickstart.`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new SelfieError("bad-config", `${file} isn't valid JSON: ${(error as Error).message}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SelfieError("bad-config", `${file} must hold a JSON object.`);
  }
  for (const key of Object.keys(parsed)) {
    if (!KNOWN_KEYS.has(key)) throw new SelfieError("bad-config", `${file} has an unknown key "${key}".`);
  }
  const { storybookDir, buildCommand } = parsed as Partial<ProjectConfig>;
  if (typeof storybookDir !== "string" || storybookDir.trim() === "") throw new SelfieError("bad-config", `${file} must say where the built Storybook is, as storybookDir.`);
  if (typeof buildCommand !== "string" || buildCommand.trim() === "") throw new SelfieError("bad-config", `${file} must say how to build the Storybook, as buildCommand.`);
  const { hunkMergeDistance } = parsed as Partial<ProjectConfig>;
  if (hunkMergeDistance !== undefined && (typeof hunkMergeDistance !== "number" || !Number.isFinite(hunkMergeDistance) || hunkMergeDistance < 0)) {
    throw new SelfieError("bad-config", `The config's hunkMergeDistance must be a non-negative number, got ${JSON.stringify(hunkMergeDistance)}.`);
  }
  return parsed as ProjectConfig;
}

export interface RenderSettings {
  readonly environment: RenderEnvironment;
  readonly environmentId: string;
  readonly initScript?: string;
  /** Absolute. */
  readonly storybookDir: string;
  /** How this project builds its Storybook, run from the Git top level, only when a person asks. */
  readonly buildCommand: string;
  /** How long to wait after the network, fonts, and images, before a screenshot. */
  readonly settleMs?: number;
  /** The bound on one story, from opening its context to its screenshot. */
  readonly storyTimeoutMs?: number;
}

/** The environment, init script, and Storybook a project uses, from its config. */
export async function resolveRenderSettings(
  repo: Repo,
  { native = false }: { readonly native?: boolean | undefined } = {},
): Promise<RenderSettings> {
  const config = await loadConfig(repo);
  const { environment: overrides = {} } = config;
  // Before it's spread, which would make an object of anything.
  if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new SelfieError("bad-config", `The config's environment must be an object, got ${JSON.stringify(overrides)}.`);
  }
  let environment: RenderEnvironment;
  try {
    environment = defineEnvironment({
      ...overrides,
      ...(native ? { runner: { kind: "native" as const } } : {}),
    });
  } catch (error) {
    if (error instanceof EnvironmentError) throw new SelfieError("bad-config", error.message);
    throw error;
  }

  let initScript: string | undefined;
  if (config.initScript !== undefined) {
    // A config file arrives with a checkout, so it stays home.
    const file = await resolveInsideWithoutSymlinks(repo.root, config.initScript);
    if (file === null) throw new SelfieError("bad-config", `The config's initScript must be inside ${repo.root}, without passing through a symlink.`);
    try {
      initScript = await readFile(file, "utf8");
    } catch (error) {
      throw new SelfieError("bad-config", `Can't read the init script at ${file}: ${(error as Error).message}`);
    }
  }
  const storybookDir = await resolveInsideWithoutSymlinks(repo.root, config.storybookDir);
  if (storybookDir === null) throw new SelfieError("bad-config", `The config's storybookDir must be inside ${repo.root}, without passing through a symlink.`);
  try {
    checkTimings(config);
  } catch (error) {
    throw new SelfieError("bad-config", `The config's ${(error as Error).message}`);
  }
  return {
    environment,
    environmentId: environmentId(environment),
    ...(initScript === undefined ? {} : { initScript }),
    storybookDir,
    buildCommand: config.buildCommand,
    ...(config.settleMs === undefined ? {} : { settleMs: config.settleMs }),
    ...(config.storyTimeoutMs === undefined ? {} : { storyTimeoutMs: config.storyTimeoutMs }),
  };
}

/** How close changed hunks group, in CSS pixels. A view multiplies it by its batch's scale. */
export async function resolveHunkMergeDistance(repo: Repo): Promise<number> {
  return (await loadConfig(repo)).hunkMergeDistance ?? 12;
}
