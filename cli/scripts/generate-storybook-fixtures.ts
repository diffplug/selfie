// Writes the images the review UI's stories show, at the paths the server would answer, and their
// real hashes and pixel diffs. Here, since `selfie-cli` may depend on `selfie-ui` and never the
// reverse. Every built Storybook runs it. The images are build output, and the hashes and diffs are
// committed, since stories import them and typechecking needs them on a fresh clone.
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { imageHashOf } from "selfie-store";
import { diffToPng } from "../src/diff.ts";
import { encodePng } from "../src/png.ts";
import { IMAGES } from "./storybook-images.ts";

const DIFFS = [
  ["changed", "golden"],
  ["tallChanged", "tallGolden"],
  ["taller", "golden"],
  ["golden", "taller"],
  ["spaced", "golden"],
  ["moved", "golden"],
  ["mixed", "golden"],
  ["several", "golden"],
  ["pushed", "long"],
  ["doubleChanged", "doubleGolden"],
] as const satisfies readonly (readonly [keyof typeof IMAGES, keyof typeof IMAGES])[];

const ui = fileURLToPath(new URL("../../ui/", import.meta.url));
const output = path.join(ui, "storybook-fixtures/api");
await rm(output, { recursive: true, force: true });
await mkdir(path.join(output, "images"), { recursive: true });

const hashes: Record<string, string> = {};
for (const [name, image] of Object.entries(IMAGES)) {
  const hash = await imageHashOf(image);
  hashes[name] = hash;
  await writeFile(path.join(output, "images", hash), await encodePng(image));
}

const pixelDiffs: Record<string, unknown> = {};
for (const [current, golden] of DIFFS) {
  const { diff, png } = await diffToPng(IMAGES[current], IMAGES[golden]);
  pixelDiffs[`${current}-${golden}`] = diff;
  const directory = path.join(output, "diffs", hashes[current]!, hashes[golden]!);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "image"), png);
  // What `/api/diffs/:current/:golden` answers, which a static server finds as this directory's index.
  await writeFile(path.join(directory, "index.html"), JSON.stringify(diff));
}

// What a live story's frame shows in a story of the screen itself, which has no other Storybook to frame.
for (const [build, color] of [["current", "#1a7f37"], ["golden", "#0969da"]] as const) {
  const directory = path.join(ui, "storybook-fixtures/live-story", build);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "iframe.html"),
    `<!doctype html><title>${build}</title><body style="margin:0;font:48px sans-serif"><button style="margin:64px;padding:24px 48px;font:inherit;color:#fff;background:${color};border:0;border-radius:12px">The ${build} button</button>`,
  );
}

// A story that takes the keyboard as it loads, as a terminal does.
const grabbing = path.join(ui, "storybook-fixtures/live-story/grabbing");
await mkdir(grabbing, { recursive: true });
await writeFile(path.join(grabbing, "iframe.html"), `<!doctype html><title>grabbing</title><body style="margin:0"><input id="typing" aria-label="typing" style="margin:64px;font:48px sans-serif"><script>setTimeout(() => document.getElementById("typing").focus(), 50);</script>`);

await writeFile(
  path.join(ui, "src/client/stories/images.generated.ts"),
  `// Written by cli/scripts/generate-storybook-fixtures.ts.
import type { PixelDiff } from "../../shared/api.ts";

export const HASHES = ${JSON.stringify(hashes, null, 2)} as const;

export const PIXEL_DIFFS = ${JSON.stringify(pixelDiffs, null, 2)} satisfies Record<string, PixelDiff>;
`,
);
