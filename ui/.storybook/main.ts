import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { StorybookConfig } from "@storybook/react-vite";

// selfie.dev's files at the root, as Cloudflare serves them, since `welcome.html` and `404.html` name
// theirs from `/`. Its `index.html` is `home.html` here, since Storybook's own page is `index.html`.
// Only what a page loads, since a kept built Storybook keeps every byte: no PNG a `<picture>` has a
// WebP of, no social preview, which only crawlers fetch, and no image prompts.
const SITE = new URL("../../site/public/", import.meta.url);
const siteFiles = readdirSync(SITE, { recursive: true, encoding: "utf8" }).filter((file) => statSync(new URL(file, SITE)).isFile());
const unloaded = (file: string) =>
  file === "_redirects" || file === "img/og.png" || file.endsWith(".json") || (file.endsWith(".png") && siteFiles.includes(file.replace(/\.png$/, ".webp")));
const site = siteFiles
  .filter((file) => !unloaded(file))
  .map((file) => ({ from: `../../site/public/${file}`, to: `/${file}` }));
for (const file of readdirSync(new URL("../../site/", import.meta.url))) {
  if (/\.(html|css|js)$/.test(file)) {
    site.push({ from: `../../site/${file}`, to: file === "index.html" ? "/home.html" : `/${file}` });
  }
}

const config: StorybookConfig = {
  stories: ["../src/**/*.stories.tsx"],
  framework: "@storybook/react-vite",
  // Selfie's own addon, from source, as `addons: ["selfie.dev"]` is to anyone else.
  addons: [fileURLToPath(new URL("../../cli/src/storybook/preset.ts", import.meta.url))],
  // Screens ask for images at the server's own paths, so these answer them with no change to a
  // screen. `cli/scripts/generate-storybook-fixtures.ts` writes them before each build.
  staticDirs: ["../storybook-fixtures", ...site],
  core: { disableTelemetry: true },
};

export default config;
