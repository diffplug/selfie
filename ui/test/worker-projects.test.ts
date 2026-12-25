import { afterEach, expect, it, vi } from "vitest";
import { passes } from "../src/worker/passes.ts";
import { allProjects, projects } from "../src/worker/projects.ts";

afterEach(() => void vi.restoreAllMocks());

it("hosts the secret's projects after the public ones", () => {
  const hidden = { id: "7", owner: "someone", name: "hidden", defaultBranch: "main" };
  expect(allProjects(JSON.stringify([hidden]))).toEqual([...projects, hidden]);
  expect(allProjects(undefined)).toEqual(projects);
});

it("hosts only the public projects when the secret can't be read, and never logs what it says", () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const secret of ["hidden, not JSON", '{"name":"hidden"}', '[{"id":"x","owner":"someone","name":"hidden","defaultBranch":"main"}]', '[{"id":"7","name":"hidden"}]', "[null]"]) {
    expect(allProjects(secret), secret).toEqual(projects);
  }
  expect(logged).toHaveBeenCalledTimes(5);
  expect(JSON.stringify(logged.mock.calls)).not.toContain("hidden");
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
  for (const junk of ["", "built-storybooks", "1000-", "9999-" + "0".repeat(64)]) expect(await storybook.check(junk, "42/build", 999)).toBe("invalid");
});
