// The origin each kept built Storybook has to itself, so that one's code can't reach another's page, what it
// stored, or its link. See docs/specs/cloud.md -> Origins.

/** Half of a SHA-256, so nobody can make a build that lands on another's origin, and it fits in a DNS label of 63. */
const LABEL = /^[0-9a-f]{32}$/;
const encoder = new TextEncoder();

/** A build's own origin, one level under the site. Its project is hashed in, so two projects with the same build share nothing. */
export async function storybookOriginOf(site: string, project: string, build: string): Promise<string> {
  const { protocol, host } = new URL(site);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(`${project}/${build}`)));
  const label = [...hash.subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${protocol}//${label}.${host}`;
}

/** Whether a URL is at some build's origin, which only the build in its path says for certain. */
export function isStorybookOrigin(url: URL, site: string): boolean {
  const { protocol, host } = new URL(site);
  const dot = url.host.indexOf(".");
  return url.protocol === protocol && url.host.slice(dot + 1) === host && LABEL.test(url.host.slice(0, dot));
}

/** Every build's origin, as a page's CSP says it. */
export function everyStorybookOrigin(site: string): string {
  const { protocol, host } = new URL(site);
  return `${protocol}//*.${host}`;
}
