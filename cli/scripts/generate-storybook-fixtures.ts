// Writes the images the review UI's stories show, at the paths the server would answer, and their
// real hashes and records. Here, since `selfie-cli` may depend on `selfie-ui` and never the reverse.
// Every built Storybook runs it. The images are build output, and the hashes and records are
// committed, since stories import them and typechecking needs them on a fresh clone.
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { imageHashOf } from "selfie-store";
import { recordOf, type DiffRecord } from "selfie-ui/derived";
import { withLiveStoryScript } from "selfie-ui/live-story";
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

// Each pair's record as Node makes it, which a story holds as a page would have read it from a server.
const records: Record<string, DiffRecord> = {};
for (const [current, golden] of DIFFS) records[`${current}-${golden}`] = await recordOf(IMAGES[current], IMAGES[golden]);

// What a live story's frame shows in a story of the screen itself, which has no other Storybook to frame, with
// Selfie's script in it, as the server adds it.
for (const [build, color] of [["current", "#1a7f37"], ["golden", "#0969da"]] as const) {
  const directory = path.join(ui, "storybook-fixtures/live-story", build);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "iframe.html"),
    withLiveStoryScript(`<!doctype html><title>${build}</title><body style="margin:0;font:48px sans-serif"><button style="margin:64px;padding:24px 48px;font:inherit;color:#fff;background:${color};border:0;border-radius:12px">The ${build} button</button>`),
  );
}

// A story that takes the keyboard as it loads, as a terminal does.
const grabbing = path.join(ui, "storybook-fixtures/live-story/grabbing");
await mkdir(grabbing, { recursive: true });
await writeFile(path.join(grabbing, "iframe.html"), withLiveStoryScript(`<!doctype html><title>grabbing</title><body style="margin:0"><input id="typing" aria-label="typing" style="margin:64px;font:48px sans-serif"><script>setTimeout(() => document.getElementById("typing").focus(), 50);</script>`));

await writeFile(
  path.join(ui, "src/client/stories/images.generated.ts"),
  `// Written by cli/scripts/generate-storybook-fixtures.ts.
import type { DiffRecord } from "../../shared/derived.ts";

export const HASHES = ${JSON.stringify(hashes, null, 2)} as const;

export const RECORDS = ${JSON.stringify(records, null, 2)} satisfies Record<string, DiffRecord>;
`,
);
