// Seeing the change. Golden and current beside each other gives the kind of change it is, and flipping, which fills the page, gives
// every pixel of it. How someone is looking stays the same from story to story, since this stays mounted across them.
import { Button, Text } from "@primer/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from "react";
import type { BoundingBox, RenderRow } from "../shared/api.ts";
import { asTheyAre, type Lineup, type Side } from "../shared/lineup.ts";
import { isOnImageOf } from "../shared/notes.ts";
import { ErrorText } from "./ActionFailure.tsx";
import { BothImages } from "./BothImages.tsx";
import type { PatchedGolden } from "./crosscuts.ts";
import { describeChange } from "./describeChange.ts";
import { lightOf, useLineup } from "./differ.ts";
import { Flip } from "./flip.ts";
import { FlipView, Pill, useFlipSide } from "./FlipView.tsx";
import { useFetched, useHotkeys } from "./hooks.ts";
import { onFlash } from "./hoveredNote.tsx";
import type { FeedbackState } from "./keptNotes.ts";
import { Keys } from "./Keys.tsx";
import { ALL, scaleWords, type Look } from "./looking.ts";
import { imageAt, readyImage } from "./painting.ts";
import { RejectionWindow } from "./RejectionWindow.tsx";
import { boxOnSide, linedOn, pointOnSide, type Noting, type PointOn, type Scene } from "./scene.ts";
import { stepped } from "./selection.ts";
import type { Images, Layer } from "./sides.ts";
import { useDrawnBox } from "./useDrawnBox.ts";

/** Holding `f` for longer than this looks at the other image only until it's let go. */
const HOLD_MS = 320;
/** From both images to the flip, how long the golden's up before it cuts. */
const TURN_MS = 150;
/** At a change come to by key. */
const VISIT_MS = 550;
/** A change taller than this is looked at from its top, in image pixels. */
const TALL = 600;

/** Both images, decoded, where one's ready already at once. */
function useDecoded(own: string | null, other: string | null) {
  const id = own === null ? null : `${own} ${other}`;
  const { data, error } = useFetched(id, async () => {
    const [first, second] = await Promise.all([imageAt(own!), other === null ? null : imageAt(other)]);
    return { own: first, other: second };
  });
  const ready = useMemo(() => {
    const [first, second] = [own === null ? undefined : readyImage(own), other === null ? null : readyImage(other)];
    return first === undefined || second === undefined ? null : { own: first, other: second };
  }, [id]);
  // The same two are the same answer, however they came, so nothing starts over.
  const found = data ?? ready;
  const decoded = useMemo(() => found, [found?.own, found?.other]);
  return { decoded, error };
}

/** A box on one of the images, in that image's own pixels, so it stays on what it's about however the two come to be lined up. */
interface On {
  readonly side: Side;
  readonly box: BoundingBox;
}

/** What someone's doing with one story's images, which is forgotten on leaving it. */
interface Looking {
  readonly story: string;
  readonly look: Look;
  /** What it's set beside, if that's not what it's compared with. */
  readonly against: Layer | null;
  /** The change stepped to while flipping, or with both images the part, which each view counts for itself, in one lineup. */
  readonly picked: { readonly filling: boolean; readonly lineup: Lineup; readonly index: number; readonly on: On | null } | null;
  /** Where a note chosen elsewhere is, to show that. */
  readonly visiting: On | null;
}
const lookingAt = (story: string): Looking => ({ story, look: ALL, against: null, picked: null, visiting: null });

interface ImageCompareProps {
  readonly row: RenderRow;
  readonly images: Images;
  /** The golden to show instead, which has accepted crosscuts drawn on it. */
  readonly patched: PatchedGolden | null;
  readonly scale: number;
  readonly mergeDistance: number;
  /** Filling the page with one image at a time, and not both beside each other. */
  readonly flipping: boolean;
  readonly onFlipping: (flipping: boolean) => void;
  readonly batchId: string;
  readonly feedback: FeedbackState;
  /** The rejection window is open on this story. */
  readonly rejecting: boolean;
  /** The rejection window's box, for whoever opens it to give the keyboard to. */
  readonly writing: RefObject<HTMLTextAreaElement | null>;
  /** Opens the rejection window, as `r` and a box drawn here ask for. */
  readonly onReject: () => void;
  readonly onStopRejecting: () => void;
  /** There's a next change to go to once this story's rejected. */
  readonly movesOn: boolean;
  /** Done rejecting this story, with at least one note, which a page may move on from. */
  readonly onRejected?: () => void;
}

export function ImageCompare({ row, images, patched, scale, mergeDistance, flipping, onFlipping, batchId, feedback, rejecting, writing, onReject, onStopRejecting, movesOn, onRejected }: ImageCompareProps) {
  const { story, imageHash } = row;
  const storyNotes = feedback.notes.filter((note) => note.story === story);
  const [held, setLooking] = useState(() => lookingAt(story));
  // In this very render, so nothing of one story is ever on another.
  const looking = held.story === story ? held : lookingAt(story);
  if (looking !== held) setLooking(looking);
  const change = (to: Partial<Looking>) => setLooking((was) => ({ ...was, ...to }));
  const { look, visiting } = looking;

  const { own } = images;
  const other = images.others.find(({ layer }) => layer === looking.against) ?? images.others[0] ?? null;
  const noted = images.others.find(({ layer }) => layer === "noted") ?? null;
  const canFlip = other !== null;
  // With one image there's nothing to set beside it, so it's all there is, and closer is all there is to do.
  const filling = flipping || !canFlip;
  // A flip that can be left for both images.
  const filled = flipping && canFlip;
  const picked = looking.picked?.filling === filling ? looking.picked : null;

  const patch = other?.layer === "golden" ? (patched?.patch ?? null) : null;
  const of = { patch, mergeDistance };
  const { linedUp, error, late } = useLineup(own === null || other === null ? null : { current: own.hash, golden: other.hash }, of);
  const { decoded, error: imageError } = useDecoded(own?.src ?? null, other?.src ?? null);
  const settled = other === null || linedUp !== null || error !== null || late;
  const scene = useMemo<Scene | null>(() => {
    if (own === null || decoded === null || !settled) return null;
    const sizeOf = ({ naturalWidth: width, naturalHeight: height }: HTMLImageElement) => ({ width, height });
    return {
      id: `${own.src} ${other?.src}`,
      current: decoded.own,
      golden: decoded.other,
      lineup: linedUp?.lineup ?? asTheyAre(sizeOf(decoded.other ?? decoded.own), sizeOf(decoded.own)),
      light: linedUp === null || other === null ? null : (at) => lightOf(own.hash, other.hash, of, at),
      shown: { current: own, golden: other },
    };
  }, [decoded, linedUp, settled, own?.src, other?.src]);

  const [flip] = useState(() => new Flip());
  const side = useFlipSide(flip);
  const actual = 1 / scale;
  const [cssPixels, setCssPixels] = useState(actual);
  const spot = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const pointOn = useRef<PointOn>(() => ({ x: 0, y: 0 }));

  const boxable = (on: Side) => scene?.shown[on]?.boxable === true;
  const sideOf = (event: PointerEvent<HTMLElement>): Side => (filling ? flip.side : event.currentTarget.dataset["side"] === "golden" ? "golden" : "current");
  const { drawn, drawnOn, clear: clearDrawn, handlers } = useDrawnBox<Side>({
    story,
    cssPixels,
    size: scene?.lineup,
    onDrawn: onReject,
    pointOn: (event, from) => {
      const at = pointOn.current(event, from);
      return scene === null ? at : pointOnSide(scene, sideOf(event), at);
    },
    drawingOn: (event) => {
      const on = sideOf(event);
      return boxable(on) ? on : undefined;
    },
  });
  // What was stepped to is on the story's own image, unless it's only in the other.
  const pick = (index: number, box: BoundingBox): Looking["picked"] => {
    if (scene === null) return null;
    const [on] = (["current", "golden"] as const).flatMap((side) => {
      const there = boxable(side) ? boxOnSide(scene, side, box) : null;
      return there === null ? [] : [{ side, box: there }];
    });
    return { filling, lineup: scene.lineup, index, on: on ?? null };
  };
  const index = picked !== null && picked.lineup === scene?.lineup ? picked.index : null;
  const meant: On | null = drawn !== null && drawnOn !== null ? { box: drawn, side: drawnOn } : (picked?.on ?? null);
  // Only while it can be shown, so what's written is never about somewhere else.
  const noteAbout = meant !== null && boxable(meant.side) ? meant : null;
  // What's written about holds still, on the image it's on.
  const shownBox = drawn !== null || rejecting ? noteAbout : null;
  const shownAt = shownBox === null || scene === null ? null : linedOn(scene, shownBox.side, shownBox.box);
  const still = shownBox !== null;
  useLayoutEffect(() => {
    flip.still = still;
  }, [still]);
  useLayoutEffect(() => {
    if (rejecting && filling && shownBox !== null && drawn === null) flip.rest(shownBox.side);
  }, [rejecting]);

  // A note chosen on the shelf, which shows where it is, on the image it's on. Kept as state, since choosing one on
  // another story goes there first, and its notes and images are only here once that's rendered.
  const [flashed, setFlashed] = useState<number | null>(null);
  useEffect(() => onFlash(setFlashed), []);
  useEffect(() => {
    const note = storyNotes.find(({ id }) => id === flashed);
    if (flashed === null || note === undefined || scene === null) return;
    const on = [own, ...images.others].find((each) => each !== null && each.boxable && each.hash === note.imageHash);
    if (on == null) return setFlashed(null);
    if (on !== own && on !== other) {
      // Comes back here once that's what this is set beside.
      if (filling) flip.enter({ side: "golden", cutAfter: null });
      clearDrawn();
      return change({ against: on.layer, look: ALL, picked: null });
    }
    setFlashed(null);
    const noteSide = on === own ? "current" : "golden";
    flip.rest(noteSide);
    if (note.box === null) return;
    change({ visiting: { side: noteSide, box: note.box }, ...(look.kind === "closer" ? { look: closeTo(linedOn(scene, noteSide, note.box)) } : {}) });
  }, [flashed, scene]);

  const closeTo = ({ x, y, width, height }: BoundingBox): Look => ({ kind: "closer", x: x + width / 2, y: y + Math.min(height, TALL) / 2 });
  const closer = () => {
    if (scene === null) return;
    if (look.kind === "closer") return change({ look: ALL });
    const { width, height } = scene.lineup;
    // What's stepped to in either view, or else the first change.
    const box = picked?.on != null ? linedOn(scene, picked.on.side, picked.on.box) : scene.lineup.changes[0]?.at;
    change({ look: spot.current !== null ? { kind: "closer", ...spot.current } : box === undefined ? { kind: "closer", x: width / 2, y: height / 2 } : closeTo(box) });
  };
  const leaveFlip = () => {
    change({ look: ALL, picked: null });
    clearDrawn();
    onFlipping(false);
  };
  const openFlip = (entry: Parameters<Flip["enter"]>[0]) => {
    flip.enter(entry);
    change({ look: ALL, picked: null, visiting: null });
    clearDrawn();
    onFlipping(true);
  };
  const turn = () => {
    if (!canFlip) return;
    if (filling) flip.go();
    else openFlip({ side: "golden", cutAfter: TURN_MS });
  };
  const visit = (by: 1 | -1) => {
    if (scene === null) return;
    const { changes } = scene.lineup;
    const next = stepped(index, changes.length, by);
    if (next === null) return;
    const box = changes[next]!.at;
    change({ picked: pick(next, box), look: closeTo(box) });
    flip.arrive(VISIT_MS);
  };

  const wentDown = useRef<number | null>(null);
  useEffect(() => {
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "f" || wentDown.current === null) return;
      const ms = performance.now() - wentDown.current;
      wentDown.current = null;
      if (ms > HOLD_MS) flip.go();
    };
    window.addEventListener("keyup", onKeyUp);
    return () => window.removeEventListener("keyup", onKeyUp);
  }, []);
  useHotkeys({
    f: () => {
      // Only a flip is looked back from, and not coming from both images.
      if (filling && canFlip) wentDown.current = performance.now();
      turn();
    },
    s: () => {
      if (filled) leaveFlip();
    },
    z: () => {
      if (!filling) {
        openFlip({ side: "golden", cutAfter: VISIT_MS });
        spot.current = null;
      }
      closer();
    },
    w: () => {
      if (noted === null || other === null) return;
      if (images.others.length === 1) return filling ? flip.go() : openFlip({ side: "golden", cutAfter: null });
      const back = other.layer === "noted";
      if (!filling) openFlip({ side: "golden", cutAfter: null });
      else flip.enter({ side: back ? "current" : "golden", cutAfter: null });
      clearDrawn();
      change({ against: back ? null : "noted", picked: null });
    },
    r: onReject,
    // With both images, they go through its parts, which that view has the keys for.
    ...(filling ? { n: () => visit(1), p: () => visit(-1) } : {}),
    Escape: () => {
      // The rejection window has it while that's open.
      if (rejecting) return;
      if (look.kind === "closer") change({ look: ALL });
      else if (filled) leaveFlip();
    },
  });

  // The notes this story's rejected with, as `rejectedStories` has it.
  const rejectedWith = storyNotes.filter((note) => isOnImageOf(note, row));
  const addNote = async (text: string) => {
    // With no box it's about the story, so on the story's own image.
    const on = noteAbout === null ? own : scene!.shown[noteAbout.side];
    const box = noteAbout?.box ?? null;
    await feedback.add({ story, batchId, imageHash: on?.hash ?? null, renderedHash: imageHash, removed: row.state === "removed", box, text });
    clearDrawn();
    change({ picked: null });
  };
  const stopRejecting = () => {
    onStopRejecting();
    clearDrawn();
  };
  // By where it's drawn, since one change can be anywhere in a folded page.
  const pieces = shownAt === null || !filling ? [] : flip.piecesAt(shownAt, "settled");
  const corner = pieces.some(({ x, width }) => x + width / 2 > flip.width / 2) ? "left" : "right";
  const rejectionWindow = rejecting && (
    <RejectionWindow
      story={story}
      notes={rejectedWith}
      movesOn={movesOn}
      writing={writing}
      corner={filled ? corner : undefined}
      onSave={addNote}
      onNext={() => {
        stopRejecting();
        onRejected?.();
      }}
      onCancel={stopRejecting}
    />
  );

  // A story with no image, as one that failed on its first render, still takes a note, on all of the story.
  if (own === null) {
    return (
      <>
        {rejectionWindow}
        <Text as="p" className="selfie-muted">
          There's no image to show.
        </Text>
      </>
    );
  }

  const noting: Noting = { notes: storyNotes, drawn: shownAt, drawnOn: shownBox?.side ?? null, handlers, pointOn };
  const words = linedUp === null ? null : describeChange(linedUp.diff, linedUp.lineup);
  const changes = scene?.lineup.changes.length ?? 0;
  return (
    <section className="selfie-images" aria-label="Images">
      {rejectionWindow}
      {imageError !== null && (
        <Text as="p" className="selfie-muted">
          The images didn't load: <ErrorText error={imageError} />
        </Text>
      )}
      {!filling && (
        <div className="selfie-change-words">
          {words !== null ? (
            <>
              <p>
                <strong>{words.headline}.</strong> {words.details}
              </p>
              <span className="selfie-muted">{words.stats}</span>
            </>
          ) : error !== null ? (
            <p className="selfie-muted">
              The pixels couldn't be compared, so nothing's marked: <ErrorText error={error} />
            </p>
          ) : (
            <p className="selfie-muted" data-pending>
              Comparing pixels…
            </p>
          )}
          <Button size="small" onClick={turn} trailingVisual={() => <Keys keys="f" />}>
            Flip
          </Button>
        </div>
      )}
      {!canFlip && row.state === "failed" && (
        <Text as="p">
          <strong>{own.words}</strong>
        </Text>
      )}
      {imageError !== null ? null : filling ? (
        <FlipView
          story={story}
          scene={scene}
          flip={flip}
          actual={actual}
          look={look}
          onLook={(next) => change({ look: next })}
          onClick={() => {
            // A box being written about is kept, whatever's clicked to look at it again.
            if (shownBox === null) (canFlip ? turn : closer)();
          }}
          onScale={setCssPixels}
          spot={spot}
          noting={noting}
        >
          {!rejecting && shownBox === null && (
            <Pill>
              {other !== null &&
                ([
                  ["golden", other],
                  ["current", own],
                ] as const).map(([on, { words: name }]) => (
                  <button key={on} type="button" className="selfie-pill-side" data-words={name} aria-pressed={side === on} onClick={() => flip.go(on)}>
                    {name}
                  </button>
                ))}
              <span className="selfie-pill-scale">{scaleWords(cssPixels * scale)}</span>
              {canFlip && index !== null && (
                <span className="selfie-pill-scale">
                  Change {index + 1} of {changes}
                </span>
              )}
              {canFlip && (
                <span>
                  <Keys keys="f" /> flip
                </span>
              )}
              <span>
                <Keys keys="z" /> {look.kind === "all" ? "closer" : "all of it"}
              </span>
              {canFlip && changes > 0 && (
                <span>
                  <Keys keys="n" /> next change
                </span>
              )}
              {noted !== null && (
                <span>
                  <Keys keys="w" /> when noted
                </span>
              )}
              {canFlip && (
                <span>
                  <Keys keys="s" /> both
                </span>
              )}
            </Pill>
          )}
        </FlipView>
      ) : (
        <BothImages
          story={story}
          scene={scene}
          actual={actual}
          part={index}
          onPart={(part, box) => change({ picked: pick(part, box), visiting: null })}
          visiting={visiting === null || scene === null ? null : linedOn(scene, visiting.side, visiting.box)}
          onOpen={(on) => {
            if (shownBox === null) openFlip({ side: on, cutAfter: null });
          }}
          onScale={setCssPixels}
          noting={noting}
        />
      )}
    </section>
  );
}
