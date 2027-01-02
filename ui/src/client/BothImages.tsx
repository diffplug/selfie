// Two images beside each other, around what changed: what kind of change it is, at a glance. Pointing at a change wipes just it to
// the other image.
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { BoundingBox } from "../shared/api.ts";
import { otherSide, type LinedChange, type Side } from "../shared/lineup.ts";
import { useHotkeys } from "./hooks.ts";
import { Keys } from "./Keys.tsx";
import { LinedImage } from "./LinedImage.tsx";
import { partsOf, regionAround } from "./looking.ts";
import { NoteBoxes } from "./NoteBoxes.tsx";
import { imageOn, notesOn, sizeOn, type Noting, type Scene } from "./scene.ts";
import { stepped } from "./selection.ts";
import { isDrag } from "./useDrawnBox.ts";
import { useRoom } from "./useRoom.ts";

const SIDES = ["golden", "current"] as const;
const GAP = 12;
const CAPTION = 28;
/** A box is a little way off what it's around, and never too small to see. */
const [OFF, LEAST] = [4, 12];

interface BothImagesProps {
  readonly story: string;
  /** With both images, or null until they've come. */
  readonly scene: Scene | null;
  readonly actual: number;
  /** The part someone stepped to, or null until they have. */
  readonly part: number | null;
  readonly onPart: (part: number, box: BoundingBox) => void;
  /** Somewhere else to show, as what a note chosen elsewhere is about. */
  readonly visiting: BoundingBox | null;
  readonly onOpen: (side: Side) => void;
  readonly onScale: (scale: number) => void;
  readonly noting: Noting;
}

/** A change, boxed on one image, which wipes to the other while it's pointed at, and only then is that drawn. `box` is around the change. */
function Change({ scene, side, color, box, region, scale, style }: { readonly scene: Scene; readonly side: Side; readonly color: LinedChange["color"]; readonly box: BoundingBox; readonly region: BoundingBox; readonly scale: number; readonly style: CSSProperties }) {
  const [pointed, setPointed] = useState(false);
  // As much of it as is in view, since a change can be most of a long page.
  const [x, y] = [Math.max(box.x, region.x), Math.max(box.y, region.y)];
  const seen = { x, y, width: Math.min(box.x + box.width, region.x + region.width) - x, height: Math.min(box.y + box.height, region.y + region.height) - y };
  if (seen.width <= 0 || seen.height <= 0) return null;
  return (
    <div className="selfie-change" style={{ ...style, borderColor: color }} onPointerEnter={() => setPointed(true)}>
      <i>
        {pointed && (
          <span style={{ left: (x - box.x) * scale, top: (y - box.y) * scale }}>
            <LinedImage image={imageOn(scene, side)} lineup={scene.lineup} side={side} region={seen} scale={scale} />
          </span>
        )}
      </i>
    </div>
  );
}

export function BothImages({ story, scene, actual, part, onPart, visiting, onOpen, onScale, noting }: BothImagesProps) {
  const area = useRef<HTMLDivElement>(null);
  const wentDown = useRef<{ readonly clientX: number; readonly clientY: number } | null>(null);
  const size = useRoom(area);
  const room = { width: Math.max(1, ((size?.width ?? 0) - GAP) / 2), height: Math.max(1, (size?.height ?? 0) - CAPTION) };
  const parts = scene === null || size === null ? [] : partsOf(scene.lineup, room, actual);
  const at = Math.min(part ?? 0, parts.length - 1);
  const region = scene === null ? null : regionAround(visiting ?? parts[at] ?? null, scene.lineup, room, actual);
  const scale = region === null ? actual : Math.min(actual, room.width / region.width, room.height / region.height);
  useLayoutEffect(() => onScale(scale), [scale]);

  const visit = (by: 1 | -1) => {
    // The first is on screen already, so the next from it is the second.
    const next = stepped(part ?? (parts.length > 1 ? 0 : null), parts.length, by);
    if (next !== null) onPart(next, parts[next]!);
  };
  useHotkeys({ n: () => visit(1), p: () => visit(-1) });

  noting.pointOn.current = (event) => {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    return region === null ? { x: 0, y: 0 } : { x: region.x + (event.clientX - left) / scale, y: region.y + (event.clientY - top) / scale };
  };
  const placed = ({ x, y, width, height }: BoundingBox): CSSProperties => ({ left: (x - region!.x) * scale, top: (y - region!.y) * scale, width: width * scale, height: height * scale });
  const around = ({ x, y, width, height }: BoundingBox): BoundingBox => {
    const [wide, high] = [Math.max(LEAST, width * scale + 2 * OFF) / scale, Math.max(LEAST, height * scale + 2 * OFF) / scale];
    return { x: x + width / 2 - wide / 2, y: y + height / 2 - high / 2, width: wide, height: high };
  };

  return (
    <div className="selfie-both" ref={area} data-pending={scene === null || undefined}>
      {scene !== null &&
        region !== null &&
        size !== null &&
        SIDES.map((side) => {
          const shown = scene.shown[side]!;
          const real = sizeOn(scene, side);
          return (
            <figure key={side} style={{ width: region.width * scale }}>
              <figcaption>
                {shown.words}
                <span className="selfie-muted">
                  {real.width}×{real.height}
                </span>
                {side === "golden" && parts.length > 1 && (
                  <span className="selfie-muted">
                    Part {at + 1} of {parts.length}, <Keys keys="n" /> next
                  </span>
                )}
              </figcaption>
              <div
                className="selfie-crop"
                data-side={side}
                style={{ width: region.width * scale, height: region.height * scale }}
                {...noting.handlers}
                onPointerDownCapture={({ clientX, clientY }) => {
                  wentDown.current = { clientX, clientY };
                }}
                onClick={({ clientX, clientY }) => {
                  const from = wentDown.current;
                  if (from === null || !isDrag(clientX - from.clientX, clientY - from.clientY)) onOpen(side);
                }}
              >
                <LinedImage image={imageOn(scene, side)} lineup={scene.lineup} side={side} region={region} scale={scale} label={`${shown.words} image of ${story}`} />
                {scene.lineup.changes.map(({ at: place, color }, index) => {
                  const box = around(place);
                  return <Change key={index} scene={scene} side={otherSide(side)} color={color} box={box} region={region} scale={scale} style={placed(box)} />;
                })}
                <NoteBoxes notes={notesOn(scene, side, noting.notes)} drawn={noting.drawnOn === side ? noting.drawn : null} size={scene.lineup} place={(box) => [placed(box)]} />
              </div>
            </figure>
          );
        })}
    </div>
  );
}
