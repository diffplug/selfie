import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type Deployment, type GitHub, nextReleaseTag, recordDeployment, releaseDay } from "../scripts/production-tag.ts";

describe("a release's tag", () => {
  it("is named for the day in Los Angeles, across UTC midnight and daylight saving", () => {
    expect(releaseDay("2026-09-11T06:59:59Z")).toBe("2026-09-10");
    expect(releaseDay("2026-09-11T07:00:00Z")).toBe("2026-09-11");
    expect(releaseDay("2026-01-02T07:59:59Z")).toBe("2026-01-01");
    expect(releaseDay("2026-01-02T08:00:00Z")).toBe("2026-01-02");
    expect(() => releaseDay("invalid")).toThrow();
  });

  it("counts a day's releases up numerically, never reusing a gap, and ignores other names", () => {
    const day = "2026-09-10";
    expect(nextReleaseTag(day, [])).toBe(`app/${day}`);
    expect(nextReleaseTag(day, [`app/${day}`])).toBe(`app/${day}--r2`);
    expect(nextReleaseTag(day, [`app/${day}--r2`, `app/${day}--r10`])).toBe(`app/${day}--r11`);
    expect(nextReleaseTag(day, ["app/2026-09-09--r20", `app/${day}-unrelated`])).toBe(`app/${day}`);
  });
});

const deployment: Deployment = { repository: "test/repo", sha: "a".repeat(40), verifiedAt: "2026-09-10T22:49:39Z", deploymentId: "123/2" };

/** GitHub's tags and refs, refusing to overwrite a ref. */
function fakeGitHub() {
  const refs: { ref: string; object: { type: string; sha: string } }[] = [];
  const tags = new Map<string, { message: string; object: { type: string; sha: string } }>();
  const writes: { path: string; body: Record<string, string> }[] = [];
  const api: GitHub = async (path, body) => {
    if (body === undefined) return path.includes("matching-refs/") ? refs : tags.get(path.split("/").at(-1)!);
    const fields = body as Record<string, string>;
    writes.push({ path, body: fields });
    if (path.endsWith("/tags")) {
      const sha = String(tags.size + 1).padStart(40, "0");
      tags.set(sha, { message: fields.message!, object: { type: fields.type!, sha: fields.object! } });
      return { sha };
    }
    expect(path.endsWith("/refs")).toBe(true);
    expect(refs.some((ref) => ref.ref === fields.ref), "Must never overwrite a ref").toBe(false);
    refs.push({ ref: fields.ref!, object: { type: "tag", sha: fields.sha! } });
    return {};
  };
  return { api, writes };
}

describe("recording a release", () => {
  it("names the deployed commit and run, is the same tag when retried, and a new one for a redeployment", async () => {
    const github = fakeGitHub();
    expect(await recordDeployment(deployment, github.api)).toBe("app/2026-09-10");
    expect(github.writes[0]!.body.object).toBe(deployment.sha);
    expect(github.writes[0]!.body.message).toMatch(/runs\/123\/attempts\/2/);
    expect(await recordDeployment(deployment, github.api)).toBe("app/2026-09-10");
    expect(github.writes).toHaveLength(2);
    expect(await recordDeployment({ ...deployment, deploymentId: "123/3" }, github.api)).toBe("app/2026-09-10--r2");
    await expect(recordDeployment({ ...deployment, sha: "b".repeat(40) }, github.api)).rejects.toThrow(/different commit/);
    expect(github.writes).toHaveLength(4);
  });

  it("fails when creating the ref fails, and never falls back to moving a tag", async () => {
    const calls: string[] = [];
    const api: GitHub = async (path, body) => {
      calls.push(path);
      if (body === undefined) return [];
      if (path.endsWith("/tags")) return { sha: "c".repeat(40) };
      throw new Error("conflict");
    };
    await expect(recordDeployment(deployment, api)).rejects.toThrow(/conflict/);
    expect(calls).toHaveLength(3);
  });
});

describe("the tag job", () => {
  const workflows = new URL("../../.github/workflows/", import.meta.url);
  const workflow = readFileSync(new URL("app-production.yml", workflows), "utf8");
  const start = workflow.indexOf("\n  tag:\n");
  const next = workflow.slice(start + 1).search(/\n  [\w-]+:\n/);
  const job = next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);

  it("is the only job in its environment", () => {
    for (const name of readdirSync(workflows).filter((file) => /\.ya?ml$/.test(file))) {
      const text = readFileSync(new URL(name, workflows), "utf8");
      expect(text.split("app-release-tag").length - 1, name).toBe(name === "app-production.yml" ? 1 : 0);
    }
    expect(job).toMatch(/\n    environment: app-release-tag\n/);
  });

  it("holds only the tagger App's token, for this repository's contents", () => {
    expect(job.match(/secrets\W+\w+/g)).toEqual(["secrets.TAGGER_PRIVATE_KEY"]);
    expect(job).not.toMatch(/github\.token|GITHUB_TOKEN:/);
    const mint = job.match(/\n        uses: actions\/create-github-app-token@[0-9a-f]{40} # v[\d.]+\n        with:\n((?: {10}[^\n]*\n)+)/);
    expect(mint, "a SHA-pinned create-github-app-token mints it").not.toBeNull();
    expect(mint![1]!.trim().split("\n").map((line) => line.trim())).toEqual([
      "client-id: ${{ vars.TAGGER_CLIENT_ID }}",
      "private-key: ${{ secrets.TAGGER_PRIVATE_KEY }}",
      "owner: diffplug",
      "repositories: selfie",
      "permission-contents: write",
    ]);
    expect(job).toMatch(/\n        id: tagger\n        uses: actions\/create-github-app-token@/);
    expect(job.match(/GH_TOKEN: .*/g)).toEqual(["GH_TOKEN: ${{ steps.tagger.outputs.token }}"]);
  });
});
