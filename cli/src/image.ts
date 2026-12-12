// A note can name an unchanged image or a former reference. Look it up by what the
// person actually saw, independently of how the batch compares today.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { imageHashOf, ImageDecodeError, isImageHash } from "selfie-store";
import { cropOf } from "selfie-ui/crosscuts";
import type { BoundingBox } from "./diff.ts";
import { SelfieError } from "./errors.ts";
import { encodePng } from "./png.ts";
import { newExportDirectory, type Project } from "./project.ts";
import { pullImage, type Remote } from "./sync.ts";

function parseBox(text: string): BoundingBox {
  const parts = text.split(",");
  const [x, y, width, height] = parts.map(Number);
  if (parts.length !== 4 || x === undefined || y === undefined || !parts.every((item) => /^\d+$/.test(item) && Number.isSafeInteger(Number(item))) || !width || !height) {
    throw new SelfieError("usage", "Use --box x,y,width,height with nonnegative integer coordinates and positive integer dimensions.");
  }
  return { x, y, width, height };
}

export async function noteImage(project: Project, hash: string, region: string | undefined, remote: Remote | null) {
  if (!isImageHash(hash)) throw new SelfieError("usage", "Expected an image hash of 64 lowercase hex digits.");
  const box = region === undefined ? null : parseBox(region);
  const read = () => project.store.getPixels(hash).catch((error: unknown) => {
    if (error instanceof ImageDecodeError) throw new SelfieError("corrupt-image", `Couldn't decode image ${hash}.`);
    throw error;
  });
  let image = await read();
  if (image === null && remote !== null) {
    await pullImage(project, remote, hash);
    image = await read();
  }
  if (image === null) throw new SelfieError("missing-image", `Image ${hash} is missing here. For a hosted note, add --remote with the review origin.`);
  if ((await imageHashOf(image)) !== hash) throw new SelfieError("corrupt-image", `The local pixels don't match image ${hash}.`);
  const { width, height } = image;
  if (box !== null && (box.x + box.width > width || box.y + box.height > height)) {
    throw new SelfieError("usage", `The box must fit inside this ${width} by ${height} image.`);
  }
  const dir = await newExportDirectory(project, "images");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "image.png");
  await writeFile(file, await encodePng(image));
  const crop = box === null ? null : { ...box, path: path.join(dir, "crop.png") };
  if (crop !== null) {
    await writeFile(crop.path, await encodePng({ width: crop.width, height: crop.height, pixels: cropOf(image, crop) }));
  }
  return { schemaVersion: 1, imageHash: hash, width, height, path: file, crop };
}
