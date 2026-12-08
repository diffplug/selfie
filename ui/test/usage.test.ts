import { expect, it } from "vitest";
import usage from "../src/worker/usage.ts";

it("keeps CPU and request day with bounded project and activity labels on both origins", () => {
  const cases = [
    ["https://app.selfie.dev/%44iffplug/Dormouse/api/batches", "1183663019", "review"],
    ["https://app.selfie.dev/api/repositories/diffplug/selfie-hackathon", "1442175397", "sync"],
    ["https://app.selfie.dev/api/projects/1183663019/images/abc", "1183663019", "sync"],
    ["https://selfieusercontent.com/1183663019/built-storybooks/hash/foo", "1183663019", "storybook"],
    ["https://app.selfie.dev/api/auth/callback/github?code=private", "shared", "shared"],
    ["https://app.selfie.dev/api/projects/unknown/foo", "shared", "shared"],
    ["https://hackathon.selfie.dev/diffplug/dormouse", "shared", "shared"],
    ["https://app.selfie.dev/%xx/dormouse", "shared", "shared"],
  ] as const;
  const points: unknown[] = [];
  usage.tail(cases.map(([url]) => ({ scriptName: "selfie-app", event: { request: { url } }, eventTimestamp: Date.UTC(2026, 11, 7, 23, 59), cpuTime: 7 })), {
    APP_ORIGIN: "https://app.selfie.dev", STORYBOOK_ORIGIN: "https://selfieusercontent.com",
    USAGE: { writeDataPoint: (point) => points.push(point) },
  });
  expect(points).toEqual([
    ...cases.slice(0, 4).map(([, id, activity]) => ({ indexes: [id], blobs: [activity, "2026-12-07"], doubles: [7, 1] })),
    { indexes: ["shared"], blobs: ["shared", "2026-12-07"], doubles: [28, 4] },
  ]);
});
