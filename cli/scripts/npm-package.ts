// Builds the `selfie.dev` npm package into a directory, ready for `npm publish` there: `docs/specs/cli.md` -> Package.
//
//   node cli/scripts/npm-package.ts <version> [out-dir]
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const NAME = "selfie.dev";
const DESCRIPTION = "Storybook snapshot testing that runs beside your coding agent, in CI, and on GitHub.";

const [version, outArg] = process.argv.slice(2);
if (version === undefined || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error("Usage: node cli/scripts/npm-package.ts <version> [out-dir]");
}
const OUT = path.resolve(outArg ?? path.join(ROOT, "npm-package"));

/** What the CLI runs, from each workspace package. The Worker in `ui/src/worker` and the client aren't run from here. */
const SOURCES = ["cli/src", "store/src", "render/src", "ui/src/server", "ui/src/shared"];
const COPIED = ["cli/skills", "ui/dist", "ui/dist-addon", "LICENSE"];
const WORKSPACE = { "selfie-cli": "cli", "selfie-store": "store", "selfie-render": "render", "selfie-ui": "ui" } as const;
/** `ui/` also depends on what only its Worker runs, so only these of its dependencies come along. */
const UI_DEPENDENCIES = ["hono", "@hono/node-server"];

interface Manifest {
  readonly license?: string;
  readonly bin?: Record<string, string>;
  readonly exports?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
}
const readManifest = async (dir: string) => JSON.parse(await readFile(path.join(ROOT, dir, "package.json"), "utf8")) as Manifest;
const manifests = Object.fromEntries(await Promise.all(Object.values(WORKSPACE).map(async (dir) => [dir, await readManifest(dir)] as const)));
const rootManifest = await readManifest(".");

const toJs = (file: string) => file.replace(/\.ts$/, ".js");
const writeJson = (file: string, value: unknown) => writeFile(file, `${JSON.stringify(value, null, 2)}\n`);

/** One import's specifier, as the published `file` needs it: a workspace package's becomes a relative path. */
function rewrite(specifier: string, file: string): string {
  if (specifier.startsWith(".")) return toJs(specifier);
  const [name, ...rest] = specifier.split("/");
  const dir = WORKSPACE[name as keyof typeof WORKSPACE];
  if (dir === undefined) return specifier;
  const target = manifests[dir]!.exports?.[rest.length === 0 ? "." : `./${rest.join("/")}`];
  if (target === undefined) throw new Error(`${dir}/package.json exports nothing at ${specifier}`);
  // An import specifier is a URL, so its separator is `/` even when this runs on Windows.
  const relative = toJs(path.relative(path.dirname(file), path.join(dir, target))).split(path.sep).join("/");
  return relative.startsWith(".") ? relative : `./${relative}`;
}

// `from "x"`, `import "x"`, and `import("x")`, which is every form the sources use.
const SPECIFIER = /\b(from\s*|import\s*\(\s*|import\s+)(["'])([^"']+)\2/g;

await Promise.all(["ui/dist/index.html", "ui/dist-addon/addon.js"].map((file) => stat(path.join(ROOT, file)))).catch(() => {
  throw new Error("Build the review UI first: pnpm build:ui");
});
await rm(OUT, { recursive: true, force: true });

let files = 0;
for (const dir of SOURCES) {
  for (const entry of await readdir(path.join(ROOT, dir), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".d.ts")) continue;
    const file = path.relative(ROOT, path.join(entry.parentPath, entry.name));
    const target = path.join(OUT, toJs(file));
    await mkdir(path.dirname(target), { recursive: true });
    const source = stripTypeScriptTypes(await readFile(path.join(ROOT, file), "utf8"), { mode: "strip" });
    await writeFile(target, source.replace(SPECIFIER, (_, lead: string, quote: string, specifier: string) => lead + quote + rewrite(specifier, file) + quote));
    files += 1;
  }
}
for (const item of COPIED) await cp(path.join(ROOT, item), path.join(OUT, item), { recursive: true });
// The container runs the worker as an ES module, by the package.json it mounts beside `src/`.
await writeJson(path.join(OUT, "render/package.json"), { type: "module" });

/** Each package's own dependencies, but no other workspace package's, and of `ui/`'s, only the ones the CLI runs. */
const dependencies: Record<string, string> = {};
for (const [dir, manifest] of Object.entries(manifests)) {
  for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
    if (!range.startsWith("workspace:") && (dir !== "ui" || UI_DEPENDENCIES.includes(name))) dependencies[name] = range;
  }
}
await writeJson(path.join(OUT, "package.json"), {
  name: NAME,
  version,
  description: DESCRIPTION,
  license: rootManifest.license,
  homepage: "https://selfie.dev",
  repository: { type: "git", url: "git+https://github.com/diffplug/selfie.git" },
  type: "module",
  bin: Object.fromEntries(Object.entries(manifests.cli!.bin ?? {}).map(([name, file]) => [name, toJs(path.posix.join("cli", file))])),
  // What Storybook loads for `addons: ["selfie.dev"]`: docs/specs/storybook-addon.md.
  exports: { "./preset": "./cli/src/storybook/preset.js", "./package.json": "./package.json" },
  engines: { node: ">=24.7.0" },
  dependencies,
});
await writeFile(
  path.join(OUT, "README.md"),
  `# Selfie\n\n${DESCRIPTION}\n\n\`\`\`sh\nnpx ${NAME} skill quickstart\n\`\`\`\n\nSee https://selfie.dev and https://github.com/diffplug/selfie.\n`,
);
console.log(`${NAME}@${version}: ${files} files in ${OUT}`);
