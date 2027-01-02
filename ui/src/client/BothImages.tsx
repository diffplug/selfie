// Two images beside each other, around what changed: what kind of change it is, at a glance. Pointing at a change wipes just it to
// the other image.
import { useLayoutEffect, useRef, type CSSProperties } from "react";
import type { BoundingBox } from "../shared/api.ts";
import { hull } from "../shared/hunks.ts";
import type { Lineup, Side } from "../shared/lineup.ts";
import { useHotkeys } from "./hooks.ts";
import { Keys } from "./Keys.tsx";
import { LinedImage } from "./LinedImage.tsx";
import type { Size } from "./looking.ts";
import { NoteBoxes } from "./NoteBoxes.tsx";
import { linedOn, notesOn, sizeOn, type Noting, type Scene } from "./scene.ts";
import { stepped } from "./selection.ts";
import { useRoom } from "./useRoom.ts";

const SIDES = ["golden", "current"] as const;
const GAP = 12;
const CAPTION = 28;
/** Kept around what changed, in image pixels. */
const MARGIN = 40;
/** Everything that changed is shown at once unless that's smaller than this, as a share of its actual size. */
const READABLE = 0.5;
/** A box is a little way off what it's around, and never too small to see. */
const [OFF, LEAST] = [4, 12];

const fits = ({ width, height }: Size, room: Size, actual: number) => Math.min(actual, room.width / (width + 2 * MARGIN), room.height / (height + 2 * MARGIN));

/** What changed, in as few parts as can each be shown large enough to read: one, for nearly every story. */
export function partsOf({ changes }: Lineup, room: Size, actual: number): readonly BoundingBox[] {
  const places = changes.map(({ at }) => at);
  const [first] = places;
  if (first === undefined) return [];
  const all = places.reduce(hull, first);
  if (fits(all, room, actual) >= READABLE * actual) return [all];
  const parts: BoundingBox[] = [];
  for (const place of [...places].sort((p, q) => p.y - q.y)) {
    const last = parts.at(-1);
    const both = last === undefined ? null : hull(last, place);
    // Joined while that costs no size either would have had alone.
    if (both !== null && fits(both, room, actual) >= Math.min(0.75 * actual, fits(last!, room, actual), fits(place, room, actual)) * 0.99) parts[parts.length - 1] = both;
    else parts.push(place);
  }
  return parts;
}

/** What to show of the images: around a part, with as much beside it as fits at actual size, so a small change keeps its surroundings. */
export function regionAround(part: BoundingBox | null, whole: Size, room: Size, actual: number): BoundingBox {
  if (part === null) return { x: 0, y: 0, width: whole.width, height: whole.height };
  const width = Math.min(whole.width, Math.max(part.width + 2 * MARGIN, room.width / actual));
  // No taller than shows at the size its width has, so a long change is read from its top and not shrunk to a ribbon.
  const scale = Math.min(actual, room.width / width);
  const height = Math.min(whole.height, room.height / scale);
  const inside = (at: number, length: number, most: number) => Math.min(most - length, Math.max(0, at));
  const y = part.height + 2 * MARGIN > height ? part.y - MARGIN : part.y + part.height / 2 - height / 2;
  return { x: inside(part.x + part.width / 2 - width / 2, width, whole.width), y: inside(y, height, whole.height), width, height };
}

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
  /** Which image what's drawn is on. */
  readonly drawnOn: Side | null;
}

export function BothImages({ story, scene, actual, part, onPart, visiting, onOpen, onScale, noting, drawnOn }: BothImagesProps) {
  const area = useRef<HTMLDivElement>(null);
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
          const [image, other] = side === "golden" ? [scene.golden!, scene.current] : [scene.current, scene.golden!];
          const real = sizeOn(scene, side);
          const beside = side === "golden" ? "current" : "golden";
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
              <div className="selfie-crop" data-side={side} style={{ width: region.width * scale, height: region.height * scale }} {...noting.handlers} onClick={() => onOpen(side)}>
                <LinedImage image={image} lineup={scene.lineup} side={side} region={region} scale={scale} label={`${shown.words} image of ${story}`} />
                {scene.lineup.changes.map(({ at: place, color }, index) => {
                  const box = around(place);
                  const seen = box.x < region.x + region.width && box.x + box.width > region.x && box.y < region.y + region.height && box.y + box.height > region.y;
                  return (
                    seen && (
                      <div key={index} className="selfie-change" style={{ ...placed(box), borderColor: color }}>
                        <i>
                          <LinedImage image={other} lineup={scene.lineup} side={beside} region={box} scale={scale} />
                        </i>
                      </div>
                    )
                  );
                })}
                <NoteBoxes notes={notesOn(scene, side, noting.notes)} drawn={null} size={scene.lineup} place={(box) => [placed(linedOn(scene, side, box))]} />
                {drawnOn === side && <NoteBoxes notes={[]} drawn={noting.drawn} size={scene.lineup} place={(box) => [placed(box)]} />}
              </div>
            </figure>
          );
        })}
    </div>
  );
}
