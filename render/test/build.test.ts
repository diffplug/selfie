import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { listBuild, servedFile } from "../src/worker/build.ts";

let build: string;
let outside: string;
let files: ReadonlySet<string>;

beforeAll(async () => {
  build = await mkdtemp(path.join(tmpdir(), "selfie-build-"));
  outside = await mkdtemp(path.join(tmpdir(), "selfie-outside-"));
  await mkdir(path.join(build, "a-directory"));
  await mkdir(path.join(build, "docs"));
  await writeFile(path.join(build, "index.json"), "{}");
  await writeFile(path.join(build, "a-directory/file.txt"), "a file");
  await writeFile(path.join(build, "docs/index.html"), "<html></html>");
  await writeFile(path.join(outside, "secret.txt"), "not the build's");
  await symlink(path.join(outside, "secret.txt"), path.join(build, "linked.txt"));
  await symlink(outside, path.join(build, "linked-directory"));
  files = await listBuild(build);
});
afterAll(async () => {
  await rm(build, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe("what a build serves", () => {
  test("is its regular files, by their paths from its root", () => {
    expect([...files].sort()).toEqual(["a-directory/file.txt", "docs/index.html", "index.json"]);
  });

  test.each([
    ["/index.json", "index.json"],
    ["/a-directory/file.txt", "a-directory/file.txt"],
    ["/a-directory//file.txt", "a-directory/file.txt"],
    ["/a-directory/../index.json", "index.json"],
    ["/a%2Ddirectory/file%2Etxt", "a-directory/file.txt"],
  ])("%s names %s", (pathname, file) => {
    expect(servedFile(files, pathname)).toBe(file);
  });

  test.each(["/docs", "/docs/", "/docs/index.html"])("%s names the directory's index.html", (pathname) => {
    expect(servedFile(files, pathname)).toBe("docs/index.html");
  });

  // A Mac's filesystem finds each of these, and Linux's finds none, so a lookup would answer by the host.
  test.each(["/INDEX.JSON", "/Index.json", "/A-Directory/file.txt", "/a-directory/FILE.TXT", "/DOCS", "/Docs/"])(
    "%s names nothing, since only the case differs",
    (pathname) => {
      expect(servedFile(files, pathname)).toBeNull();
    },
  );

  test.each(["/linked.txt", "/linked-directory/secret.txt", "/linked-directory"])(
    "%s names nothing, since a symlink isn't the build's own file",
    (pathname) => {
      expect(servedFile(files, pathname)).toBeNull();
    },
  );

  test.each([
    "/missing.txt",
    "/a-directory",
    "/a-directory/",
    "/index.json/",
    "/",
    "/%2e%2e%2fpackage.json",
    "/..%2f..%2f..%2f..%2fetc%2fpasswd",
    "/a-directory%2f..%2f..%2findex.json",
    "/index.json%00",
    "/%E0%A4%A",
  ])("%s names nothing", (pathname) => {
    expect(servedFile(files, pathname)).toBeNull();
  });

  test("the root names its index.html, as any directory does", () => {
    expect(servedFile(new Set(["index.html", "iframe.html"]), "/")).toBe("index.html");
  });
});
