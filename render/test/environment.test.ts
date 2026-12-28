import { DEFAULT_RECIPE } from "../src/worker/protocol.ts";
import { describe, expect, test } from "vitest";
import {
  defineEnvironment,
  environmentId,
  EnvironmentError,
  launchArgs,
  type RenderEnvironment,
} from "../src/environment.ts";

const DIGEST = `sha256:${"a".repeat(64)}`;
const OTHER_DIGEST = `sha256:${"b".repeat(64)}`;
const DEFAULT_IMAGE =
  "mcr.microsoft.com/playwright@sha256:741f0fb6d90c109928b4b38fa577acc2e2205993c6c4ed2a297ce0d14b2d1fc7";
const container = (image: string, platform = "linux/arm64") =>
  defineEnvironment({ runner: { kind: "container", image, platform } });

describe("defaults", () => {
  test("pin the arm64 Playwright image and the measured settings", () => {
    expect(defineEnvironment()).toEqual({
      runner: { kind: "container", image: DEFAULT_IMAGE, platform: "linux/arm64" },
      browserFlags: ["--disable-lcd-text", "--font-render-hinting=none", "--disable-partial-raster"],
      viewport: { width: 1200, height: 900 },
      scale: 1,
      recipe: DEFAULT_RECIPE,
    });
  });
});

describe("a project's recipe", () => {
  test("starts from the defaults, and keeps what it doesn't say", () => {
    const { recipe } = defineEnvironment({ recipe: { locale: "de-DE", screenshot: { fullPage: false } } });
    expect(recipe).toMatchObject({ locale: "de-DE", timezoneId: "UTC", loadImages: true, screenshot: { fullPage: false, animations: "disabled" } });
  });

  test("changes the environment's ID, as anything that can decide pixels does", () => {
    const base = environmentId(defineEnvironment());
    for (const recipe of [{ locale: "de-DE" }, { colorScheme: "dark" }, { loadImages: false }, { fixedTime: null }, { screenshot: { fullPage: false } }] as const) {
      expect(environmentId(defineEnvironment({ recipe })), JSON.stringify(recipe)).not.toBe(base);
    }
  });

  test.each([
    [{ colourScheme: "dark" }, /no setting "colourScheme"/],
    [{ headless: false }, /no setting "headless"/],
    [{ serviceWorkers: "allow" }, /no setting "serviceWorkers"/],
    [{ waitSequence: 1 }, /no setting "waitSequence"/],
    [{ colorScheme: "purple" }, /colorScheme must be/],
    [{ origin: "localhost:6006" }, /origin must be/],
    [{ origin: "http://localhost:6006/path" }, /origin must be/],
    [{ origin: "file:///etc" }, /origin must be/],
    [{ renderGlobal: "a; alert(1)" }, /renderGlobal must be/],
    [{ fixedTime: "not a date" }, /fixedTime must be/],
    [{ networkQuietMs: -1 }, /networkQuietMs must be/],
    [{ screenshot: { scale: "big" } }, /screenshot.scale must be/],
    [{ screenshot: { nope: true } }, /no setting "screenshot.nope"/],
    [{ timezoneId: "Berlin" }, /timezoneId must be/],
    [{ timezoneId: "+01:00" }, /timezoneId must be/],
    [{ locale: "not a locale" }, /locale must be/],
    [{ locale: "de_DE" }, /locale must be/],
    [{ locale: "DE-de" }, /locale must be/],
  ])("refuses %j", (recipe, message) => {
    expect(() => defineEnvironment({ recipe: recipe as never })).toThrow(message);
  });

  test.each([
    { timezoneId: "Europe/Berlin" },
    { timezoneId: "Asia/Kolkata" },
    { timezoneId: "UTC" },
    { locale: "de-DE" },
    { locale: "sr-Latn-RS" },
  ])("accepts %j", (recipe) => {
    expect(() => defineEnvironment({ recipe })).not.toThrow();
  });
});

describe("environmentId", () => {
  test("is pinned for the default environment", () => {
    // Changing this literal renders every project's stories again. Upgrading Playwright or editing
    // DEFAULT_RECIPE are the expected reasons, since the ID includes both.
    expect(environmentId(defineEnvironment())).toBe("container-linux-arm64-bb2775dcd4b907d9");
  });

  test("is deterministic and safe in a render name", () => {
    expect(environmentId(defineEnvironment())).toBe(environmentId(defineEnvironment()));
    expect(environmentId(defineEnvironment())).toMatch(/^[a-z0-9-]+$/);
  });

  test.each<[string, RenderEnvironment]>([
    ["image digest", container(`mcr.microsoft.com/playwright@${OTHER_DIGEST}`)],
    ["platform", container(DEFAULT_IMAGE, "linux/amd64")],
    ["a flag", defineEnvironment({ browserFlags: ["--disable-lcd-text"] })],
    [
      "a flag value",
      defineEnvironment({ browserFlags: ["--disable-lcd-text", "--font-render-hinting=full"] }),
    ],
    ["viewport width", defineEnvironment({ viewport: { width: 1201, height: 900 } })],
    ["viewport height", defineEnvironment({ viewport: { width: 1200, height: 901 } })],
    ["scale", defineEnvironment({ scale: 2 })],
  ])("changes with %s", (_label, changed) => {
    expect(environmentId(changed)).not.toBe(environmentId(defineEnvironment()));
  });

  test("ignores what can't change pixels: flag order, property order, an image's mirror", () => {
    const base = environmentId(container(`mcr.microsoft.com/playwright@${DIGEST}`));
    expect(environmentId(container(`mirror.example:5000/playwright@${DIGEST}`))).toBe(base);

    const reordered: RenderEnvironment = {
      recipe: { ...DEFAULT_RECIPE },
      scale: 1,
      viewport: { height: 900, width: 1200 },
      browserFlags: ["--disable-partial-raster", "--font-render-hinting=none", "--disable-lcd-text"],
      runner: { platform: "linux/arm64", image: `mcr.microsoft.com/playwright@${DIGEST}`, kind: "container" },
    };
    expect(environmentId(reordered)).toBe(base);
  });

  test("refuses an invalid environment rather than naming it", () => {
    const unpinned = {
      ...defineEnvironment(),
      runner: { kind: "container" as const, image: "playwright:latest", platform: "linux/arm64" },
    };
    expect(() => environmentId(unpinned)).toThrow(EnvironmentError);
  });
});

describe("native runner", () => {
  const native = (os: string, arch: string, osRelease = "1.0") =>
    environmentId(defineEnvironment({ runner: { kind: "native", os, osRelease, arch } }));

  test("records the OS and architecture in the ID, and never matches the container", () => {
    expect(native("darwin", "arm64")).toMatch(/^native-darwin-arm64-[0-9a-f]{16}$/);
    expect(native("darwin", "arm64")).not.toBe(environmentId(defineEnvironment()));
  });

  test("changes with the OS, its release, and the architecture", () => {
    const ids = [
      native("darwin", "arm64"),
      native("linux", "arm64"),
      native("darwin", "x64"),
      native("darwin", "arm64", "2.0"),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("{ kind: 'native' } records this machine", () => {
    const { runner } = defineEnvironment({ runner: { kind: "native" } });
    expect(runner).toMatchObject({ kind: "native", os: process.platform, arch: process.arch });
  });
});

test("launchArgs adds the keychain flags to the environment's, without changing the ID", () => {
  const environment = defineEnvironment();
  expect(launchArgs(environment)).toEqual([
    "--disable-lcd-text",
    "--font-render-hinting=none",
    "--disable-partial-raster",
    "--use-mock-keychain",
    "--password-store=basic",
  ]);
});

describe("validation", () => {
  test.each([
    "mcr.microsoft.com/playwright",
    "mcr.microsoft.com/playwright:v1.66.1-noble",
    `mcr.microsoft.com/playwright:v1.66.1-noble@${DIGEST}`,
    "playwright:latest",
    "playwright@sha256:abc",
    `playwright@sha512:${"a".repeat(64)}`,
    `playwright@sha256:${"A".repeat(64)}`,
  ])("refuses the image %s", (image) => {
    expect(() => container(image)).toThrow(/must be pinned/);
  });

  test("accepts a registry port", () => {
    expect(() => container(`registry.example:5000/a/b@${DIGEST}`)).not.toThrow();
  });

  test.each([
    ["a bad platform", { runner: { kind: "container", image: DEFAULT_IMAGE, platform: "arm64" } }],
    ["a flag with no dashes", { browserFlags: ["disable-lcd-text"] }],
    ["a repeated flag", { browserFlags: ["--font-render-hinting=none", "--font-render-hinting=full"] }],
    ["a housekeeping flag", { browserFlags: ["--use-mock-keychain"] }],
    ["a fractional viewport", { viewport: { width: 1.5, height: 900 } }],
    ["a zero viewport", { viewport: { width: 0, height: 900 } }],
    ["a zero scale", { scale: 0 }],
  ] as const)("refuses %s", (_label, overrides) => {
    expect(() => defineEnvironment(overrides as never)).toThrow(EnvironmentError);
  });

  test("refuses a platform with a variant, which Docker never reports an image as", () => {
    expect(() => container(DEFAULT_IMAGE, "linux/arm64/v8")).toThrow(/Expected os\/arch with no variant/);
  });

  test.each([
    [{ colorScheme: "dark" }, /no setting "colorScheme"/],
    [{ viewPort: { width: 400, height: 300 } }, /no setting "viewPort"/],
    [{ viewport: { widht: 400 } }, /no setting "viewport.widht"/],
    [{ runner: { kind: "container", image: DEFAULT_IMAGE, platfrom: "linux/amd64" } }, /no setting "runner.platfrom"/],
    [{ runner: { kind: "native", image: DEFAULT_IMAGE } }, /no setting "runner.image"/],
    [{ viewport: "400x300" }, /environment's viewport must be an object/],
    [{ viewport: null }, /environment's viewport must be an object/],
    [{ runner: "native" }, /environment's runner must be an object/],
    [{ recipe: "dark" }, /The recipe must be an object/],
    [{ recipe: { screenshot: false } }, /recipe's screenshot must be an object/],
    [{ browserFlags: "--disable-lcd-text" }, /Browser flags must be a list/],
    [{ scale: null }, /Scale must be/],
    // A list holding one string reads as that string to a regex, so each of these is checked as a string first.
    [{ runner: { kind: "container", image: [DEFAULT_IMAGE], platform: "linux/arm64" } }, /must be pinned/],
    [{ runner: { kind: "container", image: DEFAULT_IMAGE, platform: ["linux/arm64"] } }, /Invalid container platform/],
    [{ runner: { kind: "native", os: 1, osRelease: "1", arch: "arm64" } }, /native runner must record/],
    [{ runner: { kind: "native", os: "linux", osRelease: ["6.1"], arch: "arm64" } }, /native runner must record/],
    [{ browserFlags: [["--disable-lcd-text"]] }, /Invalid browser flag/],
    [{ browserFlags: [null] }, /Invalid browser flag/],
    ["container", /The environment must be an object/],
    [[], /The environment must be an object/],
    [null, /The environment must be an object/],
  ])("refuses %j as overrides", (overrides, message) => {
    expect(() => defineEnvironment(overrides as never)).toThrow(message);
  });
});
