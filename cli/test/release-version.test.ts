import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { newestRelease, releaseVersion } from "../scripts/release-version.ts";

const changelog = (...headings: string[]) => ["# Changelog", "", ...headings.flatMap((heading) => [heading, "", "- Something."])].join("\n");

describe("a release's version", () => {
  it("is the changelog's newest release, under Unreleased", () => {
    expect(newestRelease(changelog("## [Unreleased]", "## [0.2.0] - 2026-12-01", "## [0.1.0] - 2026-11-28"))).toBe("0.2.0");
    expect(releaseVersion("v0.2.0", changelog("## [Unreleased]", "## [0.2.0] - 2026-12-01", "## [0.1.0] - 2026-11-28"))).toBe("0.2.0");
  });

  it("refuses a tag that isn't the newest release", () => {
    const text = changelog("## [Unreleased]", "## [0.2.0] - 2026-12-01", "## [0.1.0] - 2026-11-28");
    expect(() => releaseVersion("v0.1.0", text)).toThrow(/isn't v0\.2\.0/);
    expect(() => releaseVersion("0.2.0", text)).toThrow(/isn't v0\.2\.0/);
    expect(() => releaseVersion("v0.3.0", text)).toThrow(/isn't v0\.2\.0/);
  });

  it("refuses a heading that isn't Unreleased or a dated X.Y.Z", () => {
    for (const heading of ["## [0.2.0]", "## [0.2.0] - Dec 1", "## [0.2] - 2026-12-01", "## [0.2.0-beta] - 2026-12-01", "## [Unreleased] - 2026-12-01"]) {
      expect(() => newestRelease(changelog(heading)), heading).toThrow(/isn't "## \[Unreleased\]"/);
    }
    expect(() => newestRelease(changelog("## [Unreleased]"))).toThrow(/names no release/);
  });

  it("can be read from this repository's changelog", () => {
    expect(newestRelease(readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8"))).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
