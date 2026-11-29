// Tags the commit a verified app.selfie.dev release deployed, for .github/workflows/app-production.yml:
// `docs/specs/cloud.md` -> Releases.
//
//   node scripts/production-tag.ts
//
// Needs GH_TOKEN, a token that may create `app/` tags, and GITHUB_REPOSITORY, BUILD_SHA, DEPLOYMENT_VERIFIED_AT,
// and DEPLOYMENT_ID (`<run id>/<attempt>`). See OPERATIONS.md.
import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";

/** The day a release is named for, in Pacific time, where the people releasing are. */
export function releaseDay(timestamp: string): string {
  const date = new Date(timestamp);
  assert.ok(Number.isFinite(date.getTime()), "Supply a valid deployment timestamp");
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/** `app/<day>` for a day's first release, then `app/<day>--r2`, `--r3`, and so on. */
export function nextReleaseTag(day: string, names: readonly string[]): string {
  const base = `app/${day}`;
  const pattern = new RegExp(`^${base}(?:--r(\\d+))?$`);
  let revision = 0;
  for (const name of names) {
    const match = name.match(pattern);
    if (match) revision = Math.max(revision, Number(match[1] ?? 1));
  }
  return revision === 0 ? base : `${base}--r${revision + 1}`;
}

interface GitObject {
  readonly type: string;
  readonly sha: string;
}
interface Ref {
  readonly ref: string;
  readonly object: GitObject;
}
interface Tag {
  readonly sha: string;
  readonly message: string;
  readonly object: GitObject;
}
/** GitHub's REST API: a GET without a body, a POST with one. */
export type GitHub = (path: string, body?: object) => Promise<unknown>;

export interface Deployment {
  readonly repository: string;
  readonly sha: string;
  readonly verifiedAt: string;
  /** `<run id>/<attempt>` */
  readonly deploymentId: string;
}

const github: GitHub = async (path, body) => {
  const response = await fetch(`https://api.github.com/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${process.env.GH_TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "selfie-production-tag",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${body ? "POST" : "GET"} ${path}: ${await response.text()}`);
  return response.json();
};

/** Creates the release's annotated tag and returns its name, or returns the one an earlier attempt of this run created. */
export async function recordDeployment({ repository, sha, verifiedAt, deploymentId }: Deployment, api: GitHub = github): Promise<string> {
  assert.match(repository, /^[\w.-]+\/[\w.-]+$/);
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.match(deploymentId, /^[1-9]\d*\/[1-9]\d*$/);
  const day = releaseDay(verifiedAt);
  const prefix = `repos/${repository}/git`;
  const refs = (await api(`${prefix}/matching-refs/tags/app/${day}`)) as readonly Ref[];
  const name = (ref: Ref) => ref.ref.replace("refs/tags/", "");
  const marker = `Deployment: ${deploymentId}`;
  // Rerunning only the tag job must not invent another release.
  for (const ref of refs) {
    if (ref.object.type !== "tag") continue;
    const tag = (await api(`${prefix}/tags/${ref.object.sha}`)) as Tag;
    if (tag.message.split("\n").includes(marker)) {
      assert.equal(tag.object.type, "commit");
      assert.equal(tag.object.sha, sha, "The release's tag points to a different commit");
      return name(ref);
    }
  }
  const tagName = nextReleaseTag(day, refs.map(name));
  const [runId, attempt] = deploymentId.split("/");
  const tag = (await api(`${prefix}/tags`, {
    tag: tagName,
    object: sha,
    type: "commit",
    message: `Verified production deployment\n\n${marker}\nVerified at: ${verifiedAt}\nWorkflow: https://github.com/${repository}/actions/runs/${runId}/attempts/${attempt}\n`,
  })) as Tag;
  // Create only: a release tag is never moved, and a name taken meanwhile fails the job.
  await api(`${prefix}/refs`, { ref: `refs/tags/${tagName}`, sha: tag.sha });
  return tagName;
}

if (import.meta.main) {
  const name = await recordDeployment({
    repository: process.env.GITHUB_REPOSITORY ?? "",
    sha: process.env.BUILD_SHA ?? "",
    verifiedAt: process.env.DEPLOYMENT_VERIFIED_AT ?? "",
    deploymentId: process.env.DEPLOYMENT_ID ?? "",
  });
  console.log(`Production release tagged: ${name}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `Release tag: [${name}](https://github.com/${process.env.GITHUB_REPOSITORY}/tree/${name})\n`);
  }
}
