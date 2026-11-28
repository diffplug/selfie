// The version a release tag publishes, which must be CHANGELOG.md's newest release: `docs/specs/cli.md` -> Package.
//
//   node cli/scripts/release-version.ts <tag>   prints X.Y.Z if <tag> is vX.Y.Z, the newest release, or fails
import { readFileSync } from "node:fs";

const HEADING = /^## \[(.+)\](.*)$/;
const RELEASE = /^(\d+\.\d+\.\d+)$/;
const DATE = /^ - \d{4}-\d{2}-\d{2}$/;

/** The newest release `CHANGELOG.md` names, after checking that each `## [...]` heading is `[Unreleased]` or `[X.Y.Z] - YYYY-MM-DD`. */
export function newestRelease(changelog: string): string {
  let newest: string | undefined;
  for (const line of changelog.split("\n")) {
    const heading = line.match(HEADING);
    if (heading === null) continue;
    const [, name = "", rest = ""] = heading;
    if (name === "Unreleased" && rest === "") continue;
    if (!RELEASE.test(name) || !DATE.test(rest)) throw new Error(`CHANGELOG.md: "${line}" isn't "## [Unreleased]" or "## [X.Y.Z] - YYYY-MM-DD".`);
    newest ??= name;
  }
  if (newest === undefined) throw new Error("CHANGELOG.md names no release.");
  return newest;
}

/** The version `tag` publishes: it has to be `v` and the changelog's newest release. */
export function releaseVersion(tag: string, changelog: string): string {
  const newest = newestRelease(changelog);
  if (tag !== `v${newest}`) throw new Error(`${tag} isn't v${newest}, CHANGELOG.md's newest release.`);
  return newest;
}

if (import.meta.main) {
  const [tag] = process.argv.slice(2);
  if (tag === undefined) throw new Error("Usage: node cli/scripts/release-version.ts <tag>");
  console.log(releaseVersion(tag, readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8")));
}
