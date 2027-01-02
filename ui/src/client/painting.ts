// Drawing a lined-up image on a canvas, for every view of one.
import { linedRows, rowsOn, topOn, type Band, type Lineup, type Side } from "../shared/lineup.ts";
import type { BoundingBox } from "../shared/api.ts";
import { Known } from "./known.ts";

const IMAGES_KEPT = 12;
const images = new Known<HTMLImageElement>(IMAGES_KEPT);

/** An image, decoded, so drawing it never waits. */
export const imageAt = (src: string): Promise<HTMLImageElement> =>
  images.of(src, async () => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image;
  });
/** One that's ready already, so moving to it shows nothing else first. */
export const readyImage = (src: string) => images.peek(src);

/** Blocks stay even only at a whole number of device pixels to an image pixel, so anything else is smoothed, unless it's too large to matter. */
export function smoothFor(context: CanvasRenderingContext2D, devicePixels: number): void {
  context.imageSmoothingEnabled = !Number.isInteger(devicePixels) && devicePixels < 3;
  context.imageSmoothingQuality = "high";
}

/** Where an image has no rows, in the canvas's own pixels. */
export function hatch(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, ratio: number): void {
  if (width <= 0 || height <= 0) return;
  context.save();
  context.beginPath();
  context.rect(x, y, width, height);
  context.clip();
  context.fillStyle = "#8883";
  context.fillRect(x, y, width, height);
  context.strokeStyle = "#8886";
  context.lineWidth = 5 * ratio;
  context.beginPath();
  for (let at = x - height; at < x + width; at += 16 * ratio) {
    context.moveTo(at, y + height);
    context.lineTo(at + height, y);
  }
  context.stroke();
  context.restore();
}

/** How much of `width` columns from `x` an image really has, since one may be narrower than the other. */
const columnsOn = (image: HTMLImageElement, x: number, width: number) => Math.max(0, Math.min(width, image.naturalWidth - x));

/** Each band of columns' last, which one that opened fewer gaps reaches sooner. */
export const lastBands = <Of extends Band>(bands: readonly Of[]): readonly Of[] => [...new Map(bands.map((band) => [band.x, band])).values()];

/**
 * Some of an image's rows across a band, `h` device pixels tall from `y`, hatched where only the wider image reaches. `X` is
 * the device pixel a column starts at.
 */
export function putRows(context: CanvasRenderingContext2D, image: HTMLImageElement, band: Band, from: number, rows: number, X: (x: number) => number, y: number, h: number, ratio: number): void {
  const real = columnsOn(image, band.x, band.width);
  const [x, end, right] = [X(band.x), X(band.x + real), X(band.x + band.width)];
  if (real > 0 && rows > 0) context.drawImage(image, band.x, from, real, rows, x, y, end - x, h);
  hatch(context, end, y, right - end, h, ratio);
}

/** Part of an image with its gaps open, filling the canvas at `scale` device pixels to an image pixel. */
export function paintLined(context: CanvasRenderingContext2D, image: HTMLImageElement, { bands, height }: Lineup, side: Side, region: BoundingBox, scale: number, ratio: number): void {
  // To whole device pixels, so pieces that meet have no crack between them.
  const X = (x: number) => Math.round((x - region.x) * scale);
  const Y = (y: number) => Math.round((y - region.y) * scale);
  const put = (band: Band, from: number, rows: number, top: number, bottom: number) => putRows(context, image, band, from, rows, X, Y(top), Y(bottom) - Y(top), ratio);
  context.clearRect(0, 0, context.canvas.width, context.canvas.height);
  smoothFor(context, scale);
  for (const band of bands) {
    const bottom = band.y + linedRows(band);
    if (bottom <= region.y || band.y >= region.y + region.height) continue;
    if (rowsOn(band, side) === 0) hatch(context, X(band.x), Y(band.y), X(band.x + band.width) - X(band.x), Y(bottom) - Y(band.y), ratio);
    else put(band, topOn(band, side), rowsOn(band, side), band.y, bottom);
  }
  // Its last row carries on down.
  for (const band of lastBands(bands)) if (band.y + linedRows(band) < height) put(band, image.naturalHeight - 1, 1, band.y + linedRows(band), height);
}
