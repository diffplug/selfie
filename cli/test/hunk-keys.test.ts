// A hunk's key is cached and uploaded from Node, and computed again in a browser, so both must make the
// same one of a pair. These are the keys of a fixture the review UI's stories show, decoded as the store
// decodes it. `PartlyAccepted` in `ui/src/client/DetailScreen.deltas.stories.tsx` pins the same keys from
// a canvas, in the browser that renders it.
import { decodeImage, imageHashOf } from "selfie-store";
import { sharpCodec } from "selfie-store/adapters/sharp-codec";
import { hunkKeysOf } from "selfie-ui/deltas";
import { expect, test } from "vitest";
import { IMAGES } from "../scripts/storybook-images.ts";
import { diffImages } from "../src/diff.ts";
import { encodePng } from "../src/png.ts";

/** An image as the stories' server answers it, decoded by the store's own decoder. */
const decoded = async (name: keyof typeof IMAGES) => {
  const image = await decodeImage(await encodePng(IMAGES[name]), sharpCodec);
  expect(await imageHashOf(image)).toBe(await imageHashOf(IMAGES[name]));
  return image;
};

const keysOf = async (currentName: keyof typeof IMAGES, goldenName: keyof typeof IMAGES) => {
  const [current, golden] = await Promise.all([decoded(currentName), decoded(goldenName)]);
  return hunkKeysOf(diffImages(current, golden).diff, current, golden);
};

test("the keys of fixtures' hunks, as a browser pins them too", async () => {
  expect(await keysOf("several", "golden")).toEqual([
    "160x36>160x36:1843e6604d1dcfaf0900b0bcac5ee9b378c27100cb52d3811d660b9df64704dd:c89ffb053af02df055c75152c634d8a478a67386de1e88f222dbbeee33341685",
    "160x36>160x36:c89ffb053af02df055c75152c634d8a478a67386de1e88f222dbbeee33341685:1843e6604d1dcfaf0900b0bcac5ee9b378c27100cb52d3811d660b9df64704dd",
    "1136x16>1136x16:b3dcc6b680943a55d3619d309b8048c31d1166b0dba9e5af3e8bc97c9dcac9b1:14a2de9c3c416f1f404432c01de59429d394f5400cfe0e036bd5bf732844b63f",
  ]);
  expect(await keysOf("mixed", "golden")).toEqual(["1200x704>1200x734:90ca5f0979f1e2a78cfeb28b792845983d05653b03236b0ba951b3b01f31dfdb:b9b45d2d4708ee6493951cf314b5544e5376b8b1aa3bdcc9ba3e7dc2a40a414f"]);
});
