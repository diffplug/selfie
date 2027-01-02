// Part of an image, lined up with the other one, at whatever size it's given.
import { useLayoutEffect, useRef } from "react";
import type { BoundingBox } from "../shared/api.ts";
import type { Lineup, Side } from "../shared/lineup.ts";
import { useDevicePixelRatio } from "./hooks.ts";
import { paintLined } from "./painting.ts";

export function LinedImage({ image, lineup, side, region, scale, label }: { readonly image: HTMLImageElement; readonly lineup: Lineup; readonly side: Side; readonly region: BoundingBox; readonly scale: number; readonly label?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const ratio = useDevicePixelRatio();
  const [width, height] = [region.width * scale, region.height * scale];
  useLayoutEffect(() => {
    const element = canvas.current!;
    element.width = Math.max(1, Math.round(width * ratio));
    element.height = Math.max(1, Math.round(height * ratio));
    paintLined(element.getContext("2d")!, image, lineup, side, region, scale * ratio, ratio);
  }, [image, lineup, side, region.x, region.y, width, height, scale, ratio]);
  return <canvas ref={canvas} className="selfie-lined" style={{ width, height }} {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })} />;
}
