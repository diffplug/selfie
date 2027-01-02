// What both views of a story's images show: the two, and how they line up.
import type { MouseEvent, PointerEvent, RefObject } from "react";
import type { BoundingBox, Note } from "../shared/api.ts";
import { boxOn, linedBox, type Lineup, type Side } from "../shared/lineup.ts";
import type { Showing } from "./flip.ts";
import type { Shown } from "./sides.ts";
import type { Point } from "./useDrawnBox.ts";

export interface Scene extends Showing {
  /** Which image is on each side, where the golden's side has whatever the story's own is set beside. */
  readonly shown: { readonly golden: Shown | null; readonly current: Shown };
}

/** Where a pointer is on the lined-up images, as whichever view is up has it. */
export type PointOn = (event: PointerEvent<HTMLElement>, from: Point | null) => Point;

/** What a view needs for drawing a note's box on it, and showing those there are. Boxes drawn are where they are once lined up. */
export interface Noting {
  readonly notes: readonly Note[];
  readonly drawn: BoundingBox | null;
  readonly handlers: {
    readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerMove: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerUp: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  };
  readonly pointOn: RefObject<PointOn>;
}

/** The notes on the image on a side, unless it's been redrawn, when their boxes would be in the wrong place. */
export const notesOn = ({ shown }: Scene, side: Side, notes: readonly Note[]): readonly Note[] => (shown[side]?.boxable === true ? notes.filter(({ imageHash }) => imageHash === shown[side]!.hash) : []);

export const sizeOn = (scene: Scene, side: Side) => {
  const { naturalWidth: width, naturalHeight: height } = (side === "golden" ? scene.golden : null) ?? scene.current;
  return { width, height };
};

/** Where a lined-up box is on an image, or null where that has nothing. */
export const boxOnSide = (scene: Scene, side: Side, box: BoundingBox) => boxOn(scene.lineup, side, box, sizeOn(scene, side));
export const linedOn = ({ lineup }: { readonly lineup: Lineup }, side: Side, box: BoundingBox) => linedBox(lineup, side, box);

/** Whether an event is on something over the image, not the image. */
export const isOver = (event: PointerEvent<HTMLElement> | MouseEvent<HTMLElement>) => (event.target as Element).closest("[data-over]") !== null;
