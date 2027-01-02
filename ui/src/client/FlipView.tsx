// The flip, filling the page: all of an image, folded if it's long, or closer, with a map at the side if there's much more of it.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import type { BoundingBox } from "../shared/api.ts";
import type { Flip } from "./flip.ts";
import { LinedImage } from "./LinedImage.tsx";
import { cameraFor, settledAt, type Look } from "./looking.ts";
import { NoteBoxes } from "./NoteBoxes.tsx";
import { isOver, linedOn, notesOn, type Noting, type Scene } from "./scene.ts";
import { useRoom } from "./useRoom.ts";

export const useFlipSide = (flip: Flip) => useSyncExternalStore(flip.onSide, () => flip.side);

/** What a drag has to cover to be one. */
const DRAG_PIXELS = 4;
/** How far an arrow key goes, in CSS pixels. */
const STEP = 80;
/** A map helps once there's more than this many screens of it. */
const MAP_FROM = 1.5;
const MAP = { width: 110, leastWidth: 28, margin: 32 };

/** The boxes over the canvas, which go wherever it takes what they're about. */
function Boxes({ scene, flip, noting }: { readonly scene: Scene; readonly flip: Flip; readonly noting: Noting }) {
  useSyncExternalStore(flip.onFrame, flip.frameDrawn);
  const side = useFlipSide(flip);
  const styled = (pieces: readonly BoundingBox[]) => pieces.map(({ x: left, y: top, width, height }) => ({ left, top, width, height }));
  const notes = notesOn(scene, side, noting.notes);
  const all = flip.piecesAt({ x: 0, y: 0, width: scene.lineup.width, height: scene.lineup.height });
  const [first, last] = [all[0], all.at(-1)];
  return (
    <>
      <NoteBoxes
        notes={notes}
        drawn={null}
        size={scene.lineup}
        place={(box) => styled(flip.piecesAt(linedOn(scene, side, box)))}
        {...(first === undefined || last === undefined ? {} : { frame: { inset: "auto", left: first.x, top: first.y, width: last.x + last.width - first.x, height: first.height } })}
      />
      <NoteBoxes notes={[]} drawn={noting.drawn} size={scene.lineup} place={(box) => styled(flip.piecesAt(box))} />
    </>
  );
}

/** All of a long page, small: where it changed, and which of it is on screen. */
function PageMap({ scene, flip, height, from, shown, onGo }: { readonly scene: Scene; readonly flip: Flip; readonly height: number; readonly from: number; readonly shown: number; readonly onGo: (y: number) => void }) {
  const side = useFlipSide(flip);
  const { lineup } = scene;
  const scale = Math.min(height / lineup.height, MAP.width / lineup.width);
  const go = (event: PointerEvent<HTMLElement>) => onGo((event.clientY - event.currentTarget.getBoundingClientRect().top) / scale);
  return (
    <div
      className="selfie-map"
      data-over
      aria-hidden="true"
      style={{ width: Math.max(MAP.leastWidth, lineup.width * scale), height: lineup.height * scale }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        go(event);
      }}
      onPointerMove={(event) => {
        if (event.buttons === 1) go(event);
      }}
    >
      <LinedImage image={(side === "golden" ? scene.golden : null) ?? scene.current} lineup={lineup} side={side} region={{ x: 0, y: 0, width: lineup.width, height: lineup.height }} scale={scale} />
      {lineup.changes.map(({ at, color }, index) => (
        <i key={index} style={{ top: at.y * scale, height: Math.max(3, at.height * scale), background: color }} />
      ))}
      <b style={{ top: from * scale, height: shown * scale }} />
    </div>
  );
}

interface FlipViewProps {
  readonly story: string;
  /** Null until the images have come. */
  readonly scene: Scene | null;
  readonly flip: Flip;
  /** The scale at which an image is the size its page really was. */
  readonly actual: number;
  readonly look: Look;
  readonly onLook: (look: Look) => void;
  /** A click on the image, and not a drag. */
  readonly onClick: () => void;
  readonly onScale: (scale: number) => void;
  /** Where on the images the pointer last was, to look closer there. */
  readonly spot: RefObject<{ readonly x: number; readonly y: number } | null>;
  readonly noting: Noting;
  readonly children?: ReactNode;
}

export function FlipView({ story, scene, flip, actual, look, onLook, onClick, onScale, spot, noting, children }: FlipViewProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const room = useRoom(viewport);
  const side = useFlipSide(flip);
  const lineup = scene?.lineup ?? null;
  const camera = useMemo(() => (lineup === null || room === null ? null : cameraFor(lineup, room, actual, look)), [lineup, room, actual, look]);

  useLayoutEffect(() => flip.attach(canvas.current!), [flip]);
  // Glides to a new place, and follows a scroll or a resize at once.
  const last = useRef<{ readonly scene: Scene | null; readonly look: Look } | null>(null);
  const scrolled = useRef(false);
  useLayoutEffect(() => {
    const was = last.current;
    last.current = { scene, look };
    const glides = !scrolled.current;
    scrolled.current = false;
    if (scene === null || camera === null) {
      flip.clear();
      last.current = null;
    } else if (was?.scene !== scene) flip.show(scene, camera);
    else flip.look(camera, glides && was.look !== look);
  }, [flip, scene, camera]);
  useLayoutEffect(() => {
    if (camera !== null) onScale(camera.scale);
  }, [camera?.scale]);

  noting.pointOn.current = (event, from) => {
    const { left, top } = viewport.current!.getBoundingClientRect();
    return flip.placeAt(event.clientX - left, event.clientY - top, from?.column);
  };

  const pan = (dx: number, dy: number) => {
    if (look.kind !== "closer" || camera === null || lineup === null || room === null) return;
    // From where it's been sent, since several can come between two renders.
    const from = sent.current ?? look;
    const start = settledAt(lineup, room, camera.scale, from.x, from.y);
    const next = settledAt(lineup, room, camera.scale, start.x + dx / camera.scale, start.y + dy / camera.scale);
    sent.current = next;
    scrolled.current = true;
    onLook(next);
  };
  const sent = useRef<Extract<Look, { readonly kind: "closer" }> | null>(null);
  useLayoutEffect(() => {
    sent.current = null;
  }, [look]);
  const wheel = useRef(pan);
  wheel.current = pan;
  useEffect(() => {
    const element = viewport.current!;
    const onWheel = (event: WheelEvent) => {
      // A pinch is the browser's own zoom.
      if (event.ctrlKey) return;
      event.preventDefault();
      wheel.current(event.deltaX, event.deltaY);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);
  const onKeyDown = (event: KeyboardEvent) => {
    const page = (room?.height ?? 0) * 0.9;
    const by = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP], PageUp: [0, -page], PageDown: [0, page], Home: [0, -1e9], End: [0, 1e9] }[event.key];
    if (by === undefined || look.kind !== "closer" || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    pan(by[0]!, by[1]!);
  };

  // A press holds the line where it is, and a drag from it takes the line away, to draw on the whole of that image.
  const pressed = useRef<{ readonly x: number; readonly y: number; dragged: boolean } | null>(null);
  const over = (event: PointerEvent<HTMLElement>) => {
    if (isOver(event)) return;
    const { left, top } = event.currentTarget.getBoundingClientRect();
    const [x, y] = [event.clientX - left, event.clientY - top];
    spot.current = flip.placeAt(x, y);
    const press = pressed.current;
    if (press === null) {
      if (event.buttons === 0) flip.point(x, y);
      return;
    }
    if (!press.dragged && Math.hypot(x - press.x, y - press.y) >= DRAG_PIXELS) {
      press.dragged = true;
      if (scene !== null && (scene.shown[flip.side]?.boxable ?? false)) flip.hold();
    }
    noting.handlers.onPointerMove(event);
  };
  const [clickable, setClickable] = useState(true);

  const words = (scene === null ? null : scene.shown[side])?.words ?? "Current";
  const mapped = look.kind === "closer" && camera !== null && lineup !== null && room !== null && lineup.height * camera.scale > room.height * MAP_FROM;
  return (
    <div
      ref={viewport}
      className="selfie-flip"
      data-closer={look.kind === "closer" || undefined}
      data-pending={scene === null || undefined}
      tabIndex={0}
      role="group"
      aria-label={look.kind === "closer" ? "Closer on the image. Arrow keys pan." : "All of the image"}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        setClickable(!isOver(event));
        if (isOver(event) || (pressed.current !== null && !event.isPrimary)) return;
        const { left, top } = event.currentTarget.getBoundingClientRect();
        pressed.current = { x: event.clientX - left, y: event.clientY - top, dragged: false };
        noting.handlers.onPointerDown(event);
      }}
      onPointerMove={over}
      onPointerUp={(event) => {
        noting.handlers.onPointerUp(event);
        flip.letDown();
        setClickable(pressed.current !== null && !pressed.current.dragged);
        pressed.current = null;
      }}
      onPointerCancel={(event) => {
        noting.handlers.onPointerCancel(event);
        flip.letDown();
        pressed.current = null;
      }}
      onPointerLeave={() => {
        spot.current = null;
        flip.leave();
      }}
      onClick={(event) => {
        if (clickable && !isOver(event)) onClick();
      }}
    >
      <canvas ref={canvas} role="img" aria-label={`${words} image of ${story}`} />
      {scene !== null && camera !== null && (noting.drawn !== null || noting.notes.length > 0) && <Boxes scene={scene} flip={flip} noting={noting} />}
      {mapped && (
        <PageMap
          scene={scene!}
          flip={flip}
          height={room.height - MAP.margin}
          from={-camera.top / camera.scale}
          shown={room.height / camera.scale}
          onGo={(y) => {
            scrolled.current = true;
            onLook(settledAt(lineup, room, camera.scale, look.x, y));
          }}
        />
      )}
      {children}
    </div>
  );
}

/** How long the pointer's still before what's over the image gets out of the way. */
const QUIET_MS = 2200;

/** Which image this is, and what else there is to do, over the image until the pointer's still. */
export function Pill({ children }: { readonly children: ReactNode }) {
  const [state, setState] = useState<"shown" | "moving" | "quiet">("shown");
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wake = () => {
      setState("moving");
      clearTimeout(timer);
      timer = setTimeout(() => setState("quiet"), QUIET_MS);
    };
    window.addEventListener("pointermove", wake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", wake);
    };
  }, []);
  return (
    <div className="selfie-pill" data-over data-quiet={state === "quiet" || undefined} data-pending={state === "moving" || undefined}>
      {children}
    </div>
  );
}

