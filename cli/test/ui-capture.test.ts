// A capture of a live story, which a local page keeps as any image is, for an agent to open by its hash:
// docs/specs/feedback.md -> Live notes.
import { describe, expect, test } from "vitest";
import { encodePng } from "../src/png.ts";
import { change, get, refusedWith } from "./ui-support.ts";

const png = () => encodePng({ width: 2, height: 1, pixels: new Uint8Array([255, 0, 0, 0, 0, 255]) });

describe("a capture of a live story", () => {
  test("is kept as an image, which the page and selfie image find by its hash", async () => {
    const answer = await change("/api/captures", await png());
    expect(answer.status).toBe(200);
    const { imageHash } = (await answer.json()) as { imageHash: string };
    expect(imageHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await get(`/api/images/${imageHash}`)).status).toBe(200);
    // The same pixels again are the same image.
    expect(await (await change("/api/captures", await png())).json()).toEqual({ imageHash });
  });

  test("is only a PNG, from the review page", async () => {
    await refusedWith(await change("/api/captures", await png(), { origin: "https://evil.example" }), 403, "bad-origin");
    await refusedWith(await change("/api/captures", await png(), { "x-selfie-request": "a form" }), 403, "bad-request-kind");
    await refusedWith(await change("/api/captures", new TextEncoder().encode("GIF89a")), 400, "bad-request");
    // A PNG's start, and then nothing a decoder takes.
    await refusedWith(await change("/api/captures", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])), 400, "bad-request");
    await refusedWith(await change("/api/captures", {}), 400, "bad-request");
  });
});
