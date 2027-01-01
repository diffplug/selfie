import { afterEach, expect, it, vi } from "vitest";
import { createSyncApi } from "../src/server/sync.ts";
import { sameSecret } from "../src/worker/auth.ts";
import { passes } from "../src/worker/passes.ts";
import { allProjects, projectNamed, projects, writtenDown } from "../src/worker/projects.ts";
import { isStorybookOrigin, storybookOriginOf } from "../src/worker/storybook-origins.ts";

afterEach(() => void vi.restoreAllMocks());

it("hosts the secret's projects after the public ones", () => {
  const hidden = { id: "7", owner: "someone", name: "hidden", defaultBranch: "main" };
  expect(allProjects(JSON.stringify([hidden]))).toEqual([...projects, { ...hidden, listedPrivate: true }]);
  // Whatever it says of itself.
  expect(allProjects(JSON.stringify([{ ...hidden, listedPrivate: false }])).at(-1)?.listedPrivate).toBe(true);
  // And in both lists, only as private.
  const both = { ...projects[0]!, name: "renamed" };
  expect(allProjects(JSON.stringify([both]))).toEqual([...projects.slice(1), { ...both, listedPrivate: true }]);
  expect(allProjects(undefined)).toEqual(projects);
  expect(projects.some((project) => "listedPrivate" in project)).toBe(false);
});

it("hosts only the public projects when the secret can't be read, and never logs what it says", () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const secret of ["hidden, not JSON", '{"name":"hidden"}', '[{"id":"x","owner":"someone","name":"hidden","defaultBranch":"main"}]', '[{"id":"7","name":"hidden"}]', "[null]"]) {
    expect(allProjects(secret), secret).toEqual(projects);
  }
  expect(logged).toHaveBeenCalledTimes(5);
  // One that's public here too may have been meant to be private, so it isn't hosted at all.
  const { id } = projects[0]!;
  for (const secret of [`[{"id":"${id}"`, `[{"id":"${id}"}]`, `[{"id":${id},"owner":"someone","name":"hidden","defaultBranch":"main"}]`, JSON.stringify([projects[0], { id: "7" }])]) {
    expect(allProjects(secret), secret).toEqual(projects.slice(1));
  }
  expect(JSON.stringify(logged.mock.calls)).not.toContain("hidden");
});

it("finds a project by a name it had under the same owner or another, in any capitals", () => {
  const moved = { owner: "New", name: "now", formerNames: ["before", "Old/now"] };
  for (const [owner, name] of [["new", "NOW"], ["new", "before"], ["old", "now"]]) expect(projectNamed([moved], owner, name)).toBe(moved);
  for (const [owner, name] of [["old", "before"], ["new", "old/now"], ["new", undefined], [undefined, "now"]]) expect(projectNamed([moved], owner, name)).toBeUndefined();
});

it("uses no registry row for a repository the code or the secret names, even a secret that can't be read", () => {
  expect(writtenDown(undefined, projects[0]!.id)).toBe(true);
  for (const secret of ['[{"id":"7000"', '[{"id":7000}]', '[{"id":"7000","owner":"someone","name":"hidden","defaultBranch":"main"}]']) {
    expect(writtenDown(secret, "7000"), secret).toBe(true);
    expect(writtenDown(secret, "700"), secret).toBe(false);
  }
  expect(writtenDown(undefined, "7000")).toBe(false);
});

it("takes a pass only for its own subject, purpose, and secret, and only until its time", async () => {
  const storybook = passes("secret", "storybook");
  const pass = await storybook.issue("42/build", 1000);
  expect(await storybook.check(pass, "42/build", 999)).toBe("good");
  expect(await storybook.check(pass, "42/build", 1000)).toBe("expired");
  expect(await storybook.check(pass, "42/other", 999)).toBe("invalid");
  expect(await storybook.check(pass.replace("1000", "2000"), "42/build", 999)).toBe("invalid");
  expect(await passes("secret", "view").check(pass, "42/build", 999)).toBe("invalid");
  expect(await passes("another", "storybook").check(pass, "42/build", 999)).toBe("invalid");
  // A key made from nothing is anyone's.
  for (const missing of ["", undefined as unknown as string]) expect(() => passes(missing, "storybook")).toThrow();
  for (const junk of ["", "built-storybooks", "1000-", "9999-" + "0".repeat(64)]) expect(await storybook.check(junk, "42/build", 999)).toBe("invalid");
});

it("matches nothing with a secret that was never set", async () => {
  expect(await sameSecret("a", "a")).toBe(true);
  expect(await sameSecret("b", "a")).toBe(false);
  for (const missing of ["", undefined]) for (const given of ["", "undefined", "null"]) expect(await sameSecret(given, missing)).toBe(false);
});

it("tells whoever syncs nothing of its own mistakes", async () => {
  for (const mistake of [new TypeError("reading 'hidden'"), new RangeError("Invalid blob key: hidden"), new Error("hidden")]) {
    const api = createSyncApi({ open: () => Promise.reject(mistake), findProject: () => Promise.reject(mistake) });
    const response = await api.request("/projects/42");
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("hidden");
  }
});

it("gives each build of each project an origin of its own, always the same one, saying neither", async () => {
  const site = "https://storybooks.test";
  const origin = await storybookOriginOf(site, "42", "a".repeat(64));
  // Pinned, since a link someone kept is at it.
  expect(origin).toBe("https://fa509be163a27b95b135947d87c19475.storybooks.test");
  const all = [origin, await storybookOriginOf(site, "43", "a".repeat(64)), await storybookOriginOf(site, "42", "b".repeat(64)), await storybookOriginOf(site, "4", `2${"a".repeat(64)}`)];
  expect(new Set(all).size).toBe(4);
  for (const each of all) expect(isStorybookOrigin(new URL(each), site)).toBe(true);
  const label = "0".repeat(32);
  for (const other of [site, `http://${label}.storybooks.test`, `https://${label}.storybooks.test:8443`, `https://${label}.evilstorybooks.test`, `https://${label}.storybooks.test.evil`, `https://x.${label}.storybooks.test`, `https://${label}0.storybooks.test`, "https://review.test"])
    expect(isStorybookOrigin(new URL(other), site), other).toBe(false);
});
