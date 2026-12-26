import { expect, it } from "vitest";
import usage from "../src/worker/usage.ts";

it("keeps CPU and request day with bounded project and activity labels on both origins", () => {
  const cases = [
    ["https://app.selfie.dev/%44iffplug/Dormouse/api/batches", "1183663019", "review"],
    ["https://app.selfie.dev/api/repositories/diffplug/selfie-hackathon", "1442175397", "sync"],
    ["https://app.selfie.dev/api/projects/1183663019/images/abc", "1183663019", "sync"],
    ["https://0123456789abcdef0123456789abcdef.selfieusercontent.com/1183663019/built-storybooks/hash/foo", "1183663019", "storybook"],
    ["https://app.selfie.dev/api/auth/callback/github?code=private", "shared", "shared"],
    ["https://app.selfie.dev/api/projects/unknown/foo", "shared", "shared"],
    ["https://hackathon.selfie.dev/diffplug/dormouse", "shared", "shared"],
    ["https://app.selfie.dev/%xx/dormouse", "shared", "shared"],
  ] as const;
  const points: unknown[] = [];
  usage.tail(cases.map(([url]) => ({ scriptName: "selfie-app", event: { request: { url } }, eventTimestamp: Date.UTC(2026, 11, 7, 23, 59), cpuTime: 7 })), {
    APP_ORIGIN: "https://app.selfie.dev", STORYBOOK_SITE: "https://selfieusercontent.com",
    USAGE: { writeDataPoint: (point) => points.push(point) },
  });
  expect(points).toEqual([
    ...cases.slice(0, 4).map(([, id, activity]) => ({ indexes: [id], blobs: [activity, "2026-12-07"], doubles: [7, 1] })),
    { indexes: ["shared"], blobs: ["shared", "2026-12-07"], doubles: [28, 4] },
  ]);
});

it("counts a private project's usage, its built Storybooks' passes and all, once it's told the project's name", () => {
  const PRIVATE_PROJECTS = JSON.stringify([{ id: "7", owner: "someone", name: "hidden", defaultBranch: "main" }]);
  const urls = ["https://app.selfie.dev/someone/hidden/api/stories", "https://0123456789abcdef0123456789abcdef.selfieusercontent.com/7/123-abc/built-storybooks/hash/foo"];
  const labels = (secret: string | undefined) => {
    const points: { indexes: string[]; blobs: string[] }[] = [];
    usage.tail(urls.map((url) => ({ scriptName: "selfie-app", event: { request: { url } }, eventTimestamp: 0, cpuTime: 1 })), {
      APP_ORIGIN: "https://app.selfie.dev", STORYBOOK_SITE: "https://selfieusercontent.com",
      ...(secret === undefined ? {} : { PRIVATE_PROJECTS: secret }),
      USAGE: { writeDataPoint: (point) => points.push(point) },
    });
    return points.map(({ indexes, blobs }) => [indexes[0], blobs[0]]);
  };
  expect(labels(PRIVATE_PROJECTS)).toEqual([["7", "review"], ["7", "storybook"]]);
  expect(labels(undefined)).toEqual([["shared", "shared"]]);
});
