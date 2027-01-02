// What both views of a story's images show: the two, and how they line up.
import type { MouseEvent, PointerEvent, RefObject } from "react";
import type { BoundingBox, Note } from "../shared/api.ts";
import { boxOn, linedBox, rowOn, type Side } from "../shared/lineup.ts";
import type { Showing } from "./flip.ts";
import type { Shown } from "./sides.ts";
import type { Point } from "./useDrawnBox.ts";

export interface Scene extends Showing {
  /** Which image is on each side, where the golden's side has whatever the story's own is set beside. */
  readonly shown: { readonly golden: Shown | null; readonly current: Shown };
}

/** Where a pointer is on the lined-up images, as whichever view is up has it. */
export type PointOn = (event: PointerEvent<HTMLElement>, from: Point | null) => Point;

/** What a view needs for drawing a note's box on it, and showing those there are. Notes' boxes are in their own image's pixels, and the drawn one is where it is once lined up. */
export interface Noting {
  readonly notes: readonly Note[];
  readonly drawn: BoundingBox | null;
  /** Which image that's on. */
  readonly drawnOn: Side | null;
  readonly handlers: {
    readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerMove: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerUp: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  };
  readonly pointOn: RefObject<PointOn>;
}

/** The notes on the image on a side, their boxes lined up, unless it's been redrawn, when those would be in the wrong place. */
export function notesOn(scene: Scene, side: Side, notes: readonly Note[]): readonly Note[] {
  const shown = scene.shown[side];
  if (shown?.boxable !== true) return [];
  return notes.filter(({ imageHash }) => imageHash === shown.hash).map((note) => (note.box === null ? note : { ...note, box: linedOn(scene, side, note.box) }));
}

/** What a side has up, which with one image is that on both. */
export const imageOn = (scene: Scene, side: Side): HTMLImageElement => (side === "golden" ? scene.golden : null) ?? scene.current;

export const sizeOn = (scene: Scene, side: Side) => {
  const { naturalWidth: width, naturalHeight: height } = imageOn(scene, side);
  return { width, height };
};

/** Where a lined-up box is on an image, or null where that has nothing. */
export const boxOnSide = (scene: Scene, side: Side, box: BoundingBox) => boxOn(scene.lineup, side, box, sizeOn(scene, side));
export const linedOn = (scene: Scene, side: Side, box: BoundingBox) => linedBox(scene.lineup, side, box);

/** A lined-up place in an image's own pixels, or the nearest it has. */
export function pointOnSide(scene: Scene, side: Side, at: Point): Point {
  const { width, height } = sizeOn(scene, side);
  return { ...at, x: Math.min(width, at.x), y: Math.min(height, rowOn(scene.lineup, side, at.x, at.y)) };
}

/** Whether an event is on something over the image, not the image. */
export const isOver = (event: PointerEvent<HTMLElement> | MouseEvent<HTMLElement>) => (event.target as Element).closest("[data-over]") !== null;
