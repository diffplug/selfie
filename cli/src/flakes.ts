// Renders a built Storybook several times and says what wasn't the same each time. It records no
// run and stores nothing, so it can't change a review. See docs/specs/cli.md -> Flakes.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { render as realRender, storyPathName, type Manifest, type ManifestStory, type RenderProgressEvent, type StoryError } from "selfie-render";
import { decodeImage, type RawImage } from "selfie-store";
import { sharpCodec } from "selfie-store/adapters/sharp-codec";
import type { RenderProgress } from "selfie-ui/app";
import { paintDiff } from "selfie-ui/diff-image";
import { diffImages } from "selfie-ui/differ";
import { advanceRenderProgress, describeRenderProgress } from "selfie-ui/render-progress";
import { resolveRenderSettings } from "./config.ts";
import type { PixelDiff } from "./diff.ts";
import { regularFileInside } from "./paths.ts";
import { newFlakesDirectory, type Project } from "./project.ts";
import { encodePng } from "./png.ts";
import { assertStoriesRendered, renderInput, runBuild, type RenderBatchOptions } from "./review.ts";

/** What can vary about a story from one render to the next, or shouldn't happen in any of them. */
export type FlakeKind = "pixels" | "failed" | "timeout" | "request" | "play" | "errors";

export interface FlakyStory {
  readonly story: string;
  readonly kinds: readonly FlakeKind[];
  /** How many different images the renders made. */
  readonly distinctImages: number;
  /** The biggest difference from the first render, without its hunks. Null if no render's pixels differ from the first's. */
  readonly worst: Omit<PixelDiff, "hunks"> | null;
  /** That pair, and a picture of what differs. */
  readonly images: { readonly first: string; readonly other: string; readonly diff: string } | null;
  /** Each different error, and in how many of the renders. */
  readonly errors: readonly (StoryError & { readonly renders: number })[];
}

export interface FlakeReport {
  readonly environment: string;
  readonly renders: number;
  readonly stories: number;
  /** Biggest pixel difference first, counting what moved and what's spacing, so what most likely has one big cause comes first. */
  readonly flaky: readonly FlakyStory[];
  readonly warnings: readonly string[];
  /** This run's own, holding every render's images. */
  readonly directory: string;
}

export interface FlakeOptions extends RenderBatchOptions {
  readonly times: number;
  readonly concurrency?: number | undefined;
}

/** Often enough that a long render doesn't look stuck, and few enough to read. */
const PROGRESS_LINE_EVERY_MS = 10_000;

/** Says how one render is going, with whatever `prefix` says about which it is. */
function progressLines(log: (line: string) => void, prefix: string): (progress: RenderProgressEvent) => void {
  const startedAtMs = Date.now();
  let progress: RenderProgress = { total: 0, finished: 0, startedAtMs, firstStoryStartedAtMs: null };
  let saidAt = startedAtMs;
  return (event) => {
    const now = Date.now();
    progress = advanceRenderProgress(progress, event, now);
    if (now - saidAt < PROGRESS_LINE_EVERY_MS) return;
    saidAt = now;
    log(`${prefix}: ${describeRenderProgress(progress, now)}`);
  };
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** How different a pair is. What the differ calls moved or spacing still differs. */
const differing = (diff: Omit<PixelDiff, "hunks"> | null) => (diff === null ? 0 : diff.changedPixels + diff.movedPixels + diff.spacingPixels);

function kindsOfErrors(perRender: readonly (readonly StoryError[])[]): { kinds: FlakeKind[]; errors: (StoryError & { renders: number })[] } {
  const seen = new Map<string, StoryError & { renders: number }>();
  for (const errors of perRender) {
    for (const [key, error] of new Map(errors.map((error) => [`${error.source}\n${error.message}`, error]))) {
      const known = seen.get(key);
      if (known === undefined) seen.set(key, { ...error, renders: 1 });
      else known.renders += 1;
    }
  }
  const errors = [...seen.values()];
  const kinds = new Set<FlakeKind>();
  for (const { source, renders } of errors) {
    // Waiting on the network always counts, and so does a play function that throws in every
    // render, since a review blocks on it. Anything else is the project's own code, which is only a
    // flake if it comes and goes.
    if (source === "timeout" || source === "request") kinds.add(source);
    else if (renders < perRender.length) kinds.add("errors");
    else if (source === "play") kinds.add("play");
  }
  return { kinds: [...kinds], errors };
}

async function compare(
  id: string,
  directory: string,
  rendered: readonly { readonly at: number; readonly story: ManifestStory }[],
): Promise<Pick<FlakyStory, "distinctImages" | "worst" | "images">> {
  // The worker can write here, so a manifest's path is checked as a review checks it.
  const images = (
    await Promise.all(
      rendered.map(async ({ at, story }) => {
        if (story.file === null) return [];
        const checked = await regularFileInside(path.join(directory, String(at)), story.file);
        if ("refused" in checked) return [];
        const bytes = await readFile(checked.file);
        return [{ file: checked.file, bytes, hash: sha256(bytes) }];
      }),
    )
  ).flat();
  const first = images[0];
  const distinct = [...new Map(images.map((image) => [image.hash, image])).values()];
  if (first === undefined || distinct.length < 2) return { distinctImages: distinct.length, worst: null, images: null };

  const firstPixels = await decodeImage(first.bytes, sharpCodec);
  let worst: (ReturnType<typeof diffImages> & { other: string; pixels: RawImage }) | null = null;
  for (const other of distinct.slice(1)) {
    const pixels = await decodeImage(other.bytes, sharpCodec);
    const compared = diffImages(pixels, firstPixels);
    // Different bytes can hold the same pixels, which the differ finds no hunk in.
    if (compared.diff.hunks.length === 0) continue;
    if (worst === null || differing(compared.diff) > differing(worst.diff)) worst = { ...compared, other: other.file, pixels };
  }
  if (worst === null) return { distinctImages: distinct.length, worst: null, images: null };
  const diffFile = path.join(directory, "diffs", `${storyPathName(id)}.png`);
  await mkdir(path.dirname(diffFile), { recursive: true });
  await writeFile(diffFile, await encodePng(paintDiff(worst.pixels, worst.mask)));
  const { hunks: _hunks, ...summary } = worst.diff;
  return { distinctImages: distinct.length, worst: summary, images: { first: first.file, other: worst.other, diff: diffFile } };
}

export async function findFlakes(project: Project, options: FlakeOptions): Promise<FlakeReport> {
  const { repo } = project;
  const log = options.log ?? (() => {});
  const render = options.render ?? realRender;
  const settings = await resolveRenderSettings(repo, { native: options.native });
  if (options.build === true) await runBuild(project, settings, options.signal, log);

  const directory = await newFlakesDirectory(project);
  try {
    const manifests: Manifest[] = [];
    for (let at = 0; at < options.times; at++) {
      log(`Render ${at + 1} of ${options.times}`);
      const onProgress = progressLines(log, `Render ${at + 1} of ${options.times}`);
      const input = renderInput({ outDir: path.join(directory, String(at)), log: () => {} }, settings, { ...options, onProgress });
      const manifest = await render(options.concurrency === undefined ? input : { ...input, concurrency: options.concurrency });
      // Before the other renders, which would select the same nothing.
      if (at === 0) assertStoriesRendered(manifest.stories.length, settings.storybookDir, options.stories);
      manifests.push(manifest);
    }

    const ids = new Set(manifests.flatMap(({ stories }) => stories.map(({ id }) => id)));
    const flaky: FlakyStory[] = [];
    for (const id of ids) {
      const rendered = manifests.flatMap(({ stories }, at) => stories.filter((story) => story.id === id).map((story) => ({ at, story })));
      const { kinds, errors } = kindsOfErrors(rendered.map(({ story }) => story.errors));
      const compared = await compare(id, directory, rendered);
      if (rendered.some(({ story }) => story.status === "failed")) kinds.unshift("failed");
      if (compared.worst !== null) kinds.unshift("pixels");
      if (kinds.length > 0) flaky.push({ story: id, kinds, ...compared, errors });
    }
    flaky.sort((a, b) => differing(b.worst) - differing(a.worst) || a.story.localeCompare(b.story));
    return {
      environment: settings.environmentId,
      renders: options.times,
      stories: ids.size,
      flaky,
      warnings: [...new Set(manifests.flatMap(({ warnings }) => warnings))],
      directory,
    };
  } catch (error) {
    // No report names it, so nobody would look at it.
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
