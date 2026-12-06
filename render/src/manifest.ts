import { createHash } from "node:crypto";
import { rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RenderEnvironment } from "./environment.ts";
import type { StoryEntry } from "./storybook.ts";
import { storyError, type RenderRecipe, type StoryError, type Viewport, type WorkerRuntime, type WorkerStoryResult } from "./worker/protocol.ts";

export const MANIFEST_FILE = "manifest.json";
export const STORIES_DIR = "stories";

const UNREPORTED = "the worker never reported this story";

export interface ManifestStory {
  id: string;
  title: string;
  name: string;
  status: "ok" | "failed";
  /** Relative to the manifest. Null when the story failed. */
  file: string | null;
  width: number | null;
  height: number | null;
  /** The window it laid out in: what it declared, or else the environment's. Null if the worker never reported it. */
  viewport: Viewport | null;
  /** SHA256 of the PNG file. Not the image hash, which `docs/specs/store.md` defines over pixels. */
  pngSha256: string | null;
  /** May be non-empty on an `ok` story, such as a console error that didn't stop the render. */
  errors: StoryError[];
  durationMs: number;
}

export interface ManifestTotals {
  stories: number;
  failed: number;
}

export interface Manifest {
  schemaVersion: 1;
  environmentId: string;
  environment: RenderEnvironment;
  recipe: RenderRecipe;
  /** Project input rather than environment, so outside the environment ID. */
  settleMs: number;
  initScriptSha256: string | null;
  /** What actually ran. Null when no story needed a browser. */
  runtime: WorkerRuntime | null;
  startedAt: string;
  durationMs: number;
  warnings: string[];
  totals: ManifestTotals;
  stories: ManifestStory[];
}

/**
 * A name for a story in a path, whose ID comes from the project's build. No separator, no dot, a
 * bounded length whatever the ID's, and a hash so that IDs differing only by case or by
 * punctuation stay apart.
 */
export function storyPathName(id: string): string {
  const readable = id
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "");
  return `${readable === "" ? "story" : readable}-${createHash("sha256").update(id).digest("hex").slice(0, 10)}`;
}

export const storyFileName = (id: string): string => `${storyPathName(id)}.png`;

/** The manifest entry for one story, where a missing result means the worker never reported it. */
export function toManifestStory(
  { id, title, name }: StoryEntry,
  result: WorkerStoryResult | undefined,
  crash: string | null,
): ManifestStory {
  const { status, width, height, viewport, pngSha256, errors, durationMs } = result ?? {
    status: "failed" as const,
    width: null,
    height: null,
    viewport: null,
    pngSha256: null,
    errors: [storyError({ source: "worker", message: crash ?? UNREPORTED })],
    durationMs: 0,
  };
  return {
    id,
    title,
    name,
    status,
    file: status === "ok" ? path.posix.join(STORIES_DIR, storyFileName(id)) : null,
    width,
    height,
    viewport,
    pngSha256,
    errors,
    durationMs,
  };
}

/**
 * Why a story counts as failed, or undefined if it doesn't: one with no image for every error it
 * has, and one that rendered for its `play` errors alone, since an `ok` story's others are warnings
 * (`docs/specs/cli.md` -> What blocks).
 */
export function failureOf({ status, errors }: Pick<ManifestStory, "status" | "errors">): string | undefined {
  const failing = status === "failed" ? errors : errors.filter(({ source }) => source === "play");
  if (failing.length > 0) return failing.map(({ source, message }) => `${source}: ${message}`).join("; ");
  return status === "failed" ? "The story failed to render." : undefined;
}

export function totalsOf(stories: ManifestStory[]): ManifestTotals {
  return {
    stories: stories.length,
    failed: stories.filter((story) => failureOf(story) !== undefined).length,
  };
}

/** Atomic, so a reader never sees half a manifest. */
export async function writeManifest(outDir: string, manifest: Manifest): Promise<void> {
  const target = path.join(outDir, MANIFEST_FILE);
  await writeFile(`${target}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`);
  await rename(`${target}.tmp`, target);
}
