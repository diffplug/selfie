// Builds the `@diffplug/selfie` npm package into a directory, ready for `npm publish` there.
//
//   node cli/scripts/npm-package.ts <version> [out-dir]
//
// Node strips no types from a file under node_modules, so each source file is published as the JavaScript
// that stripping its types leaves, at the same path, with `.js` for `.ts`. Keeping the layout keeps every
// path a file finds from its own location: the skills, the review UI's built client, and the render worker
// the container mounts. The workspace packages aren't published, so an import of one becomes a relative path.
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const NAME = "@diffplug/selfie";

const [version, outArg] = process.argv.slice(2);
if (version === undefined || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error("Usage: node cli/scripts/npm-package.ts <version> [out-dir]");
}
const OUT = path.resolve(outArg ?? path.join(ROOT, "npm-package"));

/** What the CLI runs, from each workspace package. The Worker in `ui/src/worker` and the client aren't run from here. */
const SOURCES = ["cli/src", "store/src", "render/src", "ui/src/server", "ui/src/shared"];
const COPIED = ["cli/skills", "ui/dist", "LICENSE"];
const WORKSPACE = { "selfie-cli": "cli", "selfie-store": "store", "selfie-render": "render", "selfie-ui": "ui" } as const;

const readJson = async (file: string) => JSON.parse(await readFile(path.join(ROOT, file), "utf8")) as Record<string, any>;

/** A workspace import, such as `selfie-ui/local`, as the repository path its package exports it at. */
async function workspaceTarget(specifier: string): Promise<string | null> {
  const [name, ...rest] = specifier.split("/");
  const dir = WORKSPACE[name as keyof typeof WORKSPACE];
  if (dir === undefined) return null;
  const exports = (await readJson(`${dir}/package.json`)).exports as Record<string, string>;
  const target = exports[rest.length === 0 ? "." : `./${rest.join("/")}`];
  if (target === undefined) throw new Error(`${dir}/package.json exports nothing at ${specifier}`);
  return path.join(dir, target);
}

/** One import's specifier, as the published file needs it. */
async function rewrite(specifier: string, file: string): Promise<string> {
  if (specifier.startsWith(".")) return specifier.replace(/\.ts$/, ".js");
  const target = await workspaceTarget(specifier);
  if (target === null) return specifier;
  const relative = path.relative(path.dirname(file), target).replace(/\.ts$/, ".js");
  return relative.startsWith(".") ? relative : `./${relative}`;
}

// `from "x"`, `import "x"`, and `import("x")`, which is every form the sources use.
const SPECIFIER = /\b(from\s*|import\s*\(\s*|import\s+)(["'])([^"']+)\2/g;

async function publishable(source: string, file: string): Promise<string> {
  const code = stripTypeScriptTypes(source, { mode: "strip" });
  let out = "";
  let last = 0;
  for (const match of code.matchAll(SPECIFIER)) {
    const [whole, lead, quote, specifier] = match as unknown as [string, string, string, string];
    out += code.slice(last, match.index) + lead + quote + (await rewrite(specifier, file)) + quote;
    last = match.index + whole.length;
  }
  return out + code.slice(last);
}

async function* sourceFiles(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(path.join(ROOT, dir), { withFileTypes: true })) {
    const relative = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(relative);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) yield relative;
  }
}

async function dependencies(): Promise<Record<string, string>> {
  const wanted = ["hono", "@hono/node-server", "sharp", "playwright-core"];
  const found: Record<string, string> = {};
  for (const dir of Object.values(WORKSPACE)) {
    const deps = (await readJson(`${dir}/package.json`)).dependencies as Record<string, string> | undefined;
    for (const [name, range] of Object.entries(deps ?? {})) if (wanted.includes(name)) found[name] = range;
  }
  const missing = wanted.filter((name) => found[name] === undefined);
  if (missing.length > 0) throw new Error(`No workspace package depends on ${missing.join(", ")}`);
  return found;
}

await stat(path.join(ROOT, "ui/dist/index.html")).catch(() => {
  throw new Error("Build the review UI first: pnpm build:ui");
});
await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

let files = 0;
for (const dir of SOURCES) {
  for await (const file of sourceFiles(dir)) {
    const target = path.join(OUT, file.replace(/\.ts$/, ".js"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, await publishable(await readFile(path.join(ROOT, file), "utf8"), file));
    files += 1;
  }
}
for (const item of COPIED) await cp(path.join(ROOT, item), path.join(OUT, item), { recursive: true });
// The container runs the worker as an ES module, by the package.json it mounts beside `src/`.
await writeFile(path.join(OUT, "render/package.json"), `${JSON.stringify({ type: "module" }, null, 2)}\n`);

const root = await readJson("package.json");
await writeFile(
  path.join(OUT, "package.json"),
  `${JSON.stringify(
    {
      name: NAME,
      version,
      description: "Storybook snapshot testing that runs beside your coding agent, in CI, and on GitHub.",
      license: root.license,
      homepage: "https://selfie.dev",
      repository: { type: "git", url: "git+https://github.com/diffplug/selfie.git" },
      type: "module",
      bin: { selfie: "cli/src/main.js" },
      // Published as JavaScript, it needs only what Node 24 has, where the repository needs 26 to strip types.
      engines: { node: ">=24" },
      dependencies: await dependencies(),
    },
    null,
    2,
  )}\n`,
);
await writeFile(
  path.join(OUT, "README.md"),
  "# Selfie\n\nStorybook snapshot testing that runs beside your coding agent, in CI, and on GitHub.\n\n" +
    "```sh\nnpx @diffplug/selfie skill quickstart\n```\n\nSee https://selfie.dev and https://github.com/diffplug/selfie.\n",
);
console.log(`${NAME}@${version}: ${files} files in ${OUT}`);
