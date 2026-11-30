// Decoding an image in a browser, on the page or in the differ's Web Worker, so it uses nothing
// only a page has.
import { imageHashOf, type RawImage } from "selfie-store";

/** An image's bytes, or an error saying what the server answered. The page's, `fetchImage` in `api.ts`, says it so it can be tried again. */
export type FetchImage = (url: string) => Promise<Blob>;

/** An image that didn't come, with what the server answered, or null if it couldn't be reached, so whoever asked can say whether to try again. */
export class FetchFailure extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

const fetchPlainly: FetchImage = async (url) => {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new FetchFailure(`Couldn't reach the server for ${url}.`, null);
  }
  if (!response.ok) throw new FetchFailure(`The server answered ${response.status} for ${url}.`, response.status);
  return response.blob();
};

export async function decoded(url: string, fetchImage: FetchImage = fetchPlainly): Promise<ImageBitmap> {
  return createImageBitmap(await fetchImage(url), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
}

/** Rows read back from a canvas, or painted onto one, at once, so a tall image is never held twice over while it's read or drawn. Fewer cost WebKit more: at 256, a 2400×9898 image took 2.5 times as long. */
export const STRIP_ROWS = 1024;

/**
 * An image's pixels as the store has them, RGB. A canvas can disagree with the store's decoder, as on a
 * WebP that holds alpha its header says it hasn't, or with noise a browser adds against fingerprinting,
 * so they're only these pixels if they hash to the image they were fetched by.
 */
export async function pixelsOf(url: string, hash: string, fetchImage: FetchImage = fetchPlainly): Promise<RawImage> {
  const image = await decoded(url, fetchImage);
  const { width, height } = image;
  const pixels = new Uint8Array(width * height * 3);
  try {
    const context = new OffscreenCanvas(width, Math.min(height, STRIP_ROWS)).getContext("2d", { willReadFrequently: true })!;
    context.globalCompositeOperation = "copy";
    for (let top = 0; top < height; top += STRIP_ROWS) {
      const rows = Math.min(height - top, STRIP_ROWS);
      context.drawImage(image, 0, top, width, rows, 0, 0, width, rows);
      const { data } = context.getImageData(0, 0, width, rows);
      for (let from = 0, to = top * width * 3; from < data.length; from += 4, to += 3) {
        pixels[to] = data[from]!;
        pixels[to + 1] = data[from + 1]!;
        pixels[to + 2] = data[from + 2]!;
      }
    }
  } finally {
    image.close();
  }
  const decodedAs = { width, height, pixels };
  if ((await imageHashOf(decodedAs)) !== hash) throw new Error(`This browser decodes image ${hash} as other pixels, so it can't be compared here.`);
  return decodedAs;
}
