// The real stories behind the images: each built Storybook's, running, opened only when someone asks, since
// most reviews don't need them and each one is a whole page to load. A note can be written on one as it is,
// hovered or typed into: docs/specs/feedback.md -> Live notes.
import { ChevronDownIcon, ChevronRightIcon, LinkExternalIcon, XIcon } from "@primer/octicons-react";
import { Button, Heading, Link, Text } from "@primer/react";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Viewport } from "selfie-store";
import type { BatchView, LiveNote, RenderRow } from "../shared/api.ts";
import { isOnImageOf } from "../shared/notes.ts";
import { postCapture } from "./api.ts";
import { isHosted } from "./base.ts";
import { LAYER_WORDS } from "./ImageCompare.tsx";
import type { FeedbackState } from "./keptNotes.ts";
import { Keys } from "./Keys.tsx";
import { NoteBoxes } from "./NoteBoxes.tsx";
import { RejectionWindow } from "./RejectionWindow.tsx";
import { useDrawnBox } from "./useDrawnBox.ts";
import { useLiveNote } from "./useLiveNote.ts";

export const storyFrameUrl = (build: string, story: string) => `${build}iframe.html?id=${encodeURIComponent(story)}&viewMode=story`;

export function OpenInStorybook({ url, story }: { url: string; story: string }) {
  return (
    <Link href={`${url}?path=/story/${encodeURIComponent(story)}`} target="_blank" rel="noreferrer noopener">
      Open in Storybook <LinkExternalIcon />
    </Link>
  );
}

/** The page, on the Storybook's own origin, saying if it may not be what rendered this image. */
export function StorybookLinkTo({ row, view }: { row: RenderRow; view: BatchView }) {
  const { storybook } = view;
  if (storybook === null || row.state === "removed") return null;
  return (
    <>
      <OpenInStorybook url={storybook.url} story={row.story} />
      {!storybook.exactStorybook && <Text className="selfie-muted">This batch&apos;s own build wasn&apos;t kept, so it&apos;s the latest, which may not match.</Text>}
    </>
  );
}

/** Lays a story out at the size it was rendered at, and scales it to fit, as an image is. */
export function StoryFrame({
  title,
  url,
  viewport,
  frame,
  onPointer,
  onScale,
  children,
}: {
  title: string;
  url: string;
  viewport: Viewport;
  frame?: RefObject<HTMLIFrameElement | null>;
  /** Whether the pointer is over it. */
  onPointer?: (inside: boolean) => void;
  /** Its CSS pixels for each of the story's. */
  onScale?: (scale: number) => void;
  /** What shows over the story, filling it. */
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  const scale = width / viewport.width;
  useEffect(() => {
    if (scale > 0) onScale?.(scale);
  }, [scale]);

  // A story may focus itself as it loads, as a terminal does, and then this page's keys would go to
  // it. A frame gets the keyboard only by being clicked, which the pointer being over it tells.
  const pointerInside = useRef(false);
  useEffect(() => {
    const takeBack = () => {
      const focused = document.activeElement;
      if (!pointerInside.current && focused instanceof HTMLIFrameElement && box.current?.contains(focused)) focused.blur();
    };
    // After the event, since the browser only says which element has focus once it's moved.
    const onBlur = () => setTimeout(takeBack);
    window.addEventListener("blur", onBlur);
    takeBack();
    return () => window.removeEventListener("blur", onBlur);
  }, [url]);

  return (
    <div
      ref={box}
      className="selfie-live-frame"
      onPointerEnter={() => {
        pointerInside.current = true;
        onPointer?.(true);
      }}
      onPointerLeave={() => {
        pointerInside.current = false;
        onPointer?.(false);
      }}
      style={{ height: viewport.height * scale }}
    >
      {/* A new element per story, since moving one frame along would add to the browser's history. */}
      <iframe
        key={url}
        ref={frame}
        title={title}
        src={url}
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer"
        style={{ width: viewport.width, height: viewport.height, transform: `scale(${scale})` }}
      />
      {children}
    </div>
  );
}

type LiveSide = LiveNote["side"];

/** The window's words for a note beside a changed story's golden, which is for the agent and rejects nothing. */
const GOLDEN_WORDS = {
  title: "Noting the golden of",
  hint: "Tell your agent what's wrong with the golden. This doesn't reject the story. You can point to a region by dragging on the live story.",
};

/** What the page asks of its live stories as someone rejects. */
export interface LiveControl {
  /** Begins a note on the live story the pointer is over, as it is now, or stops any being written and gives false. */
  readonly reject: () => boolean;
}

export function LiveStories({
  row,
  view,
  open,
  onToggle,
  feedback,
  control,
  movesOn,
  onBegin,
  onRejected,
}: {
  row: RenderRow;
  view: BatchView;
  open: boolean;
  onToggle: () => void;
  feedback?: FeedbackState;
  /** Where the page finds what `r` does over a live story. */
  control?: RefObject<LiveControl | null>;
  /** There's a next change to go to once this story's rejected. */
  movesOn?: boolean;
  /** A note on a live story is begun, so no other is being written. */
  onBegin?: () => void;
  /** Done rejecting this story, with at least one note, which a page may move on from. */
  onRejected?: () => void;
}) {
  const { story } = row;
  const current = row.state === "removed" ? null : (view.storybook?.url ?? null);
  const golden = row.goldenStorybookUrl;
  const viewports: Readonly<Record<LiveSide, Viewport>> = { golden: row.goldenViewport ?? view.batch.viewport, current: view.storyViewports[story] ?? view.batch.viewport };
  const frames = { golden: useRef<HTMLIFrameElement>(null), current: useRef<HTMLIFrameElement>(null) };
  const [scales, setScales] = useState<Readonly<Record<LiveSide, number>>>({ golden: 1, current: 1 });
  const pointedAt = useRef<LiveSide | null>(null);

  const { noting, problem, begin, stop: stopNoting, record } = useLiveNote<LiveSide>(postCapture);
  const writing = useRef<HTMLTextAreaElement>(null);
  const side = noting?.about ?? "current";
  const { drawn, clear: clearDrawn, handlers: drawing } = useDrawnBox({
    story: `${story} ${side}`,
    cssPixels: scales[side],
    size: noting?.ready ? viewports[side] : undefined,
    onDrawn: () => writing.current?.focus(),
  });

  const stop = () => {
    stopNoting();
    clearDrawn();
  };
  // A note is on the story it was begun on, and only while its live story shows.
  useEffect(() => stop, [story, open]);

  const start = (on: LiveSide) => {
    const frame = frames[on].current;
    const box = frame?.parentElement ?? null;
    if (noting !== null || feedback === undefined || frame === null || box === null) return;
    onBegin?.();
    // Nothing shows over the story until it's held, since it would take the pointer from what it's over, and could be in
    // the capture.
    begin(on, frame, isHosted ? null : box);
  };

  useImperativeHandle(control, () => ({
    reject: () => {
      const pointed = open ? pointedAt.current : null;
      if (pointed === null) stop();
      else start(pointed);
      return pointed !== null;
    },
  }));

  const save = async (text: string) => {
    if (noting === null || !noting.ready || feedback === undefined) return;
    const { about: on } = noting;
    const said = await record(frames[on].current, drawn);
    await feedback.add({
      story,
      batchId: view.batch.id,
      // As a note on its image is: on the story's own, or with none, as when it failed, its golden.
      imageHash: on === "current" ? (row.imageHash ?? row.goldenHash) : row.goldenHash,
      renderedHash: row.imageHash,
      removed: row.state === "removed",
      box: null,
      text,
      live: { side: on, viewport: viewports[on], box: drawn, ...said },
    });
    clearDrawn();
  };

  // Whether the note being written is on the story's own image, so rejects it, as one beside a changed story's golden isn't.
  const rejects = side === "current" || row.imageHash === null || row.imageHash === row.goldenHash;

  if (current === null && golden === null) return null;
  const sideOf = (on: LiveSide, url: string | null, missing: string) => (
    <div className="selfie-live-side">
      <Heading as="h3" variant="small">
        {LAYER_WORDS[on]}
      </Heading>
      {url === null ? (
        <Text className="selfie-muted">{missing}</Text>
      ) : (
        <>
          <StoryFrame
            title={`${story}, ${on}, running`}
            url={storyFrameUrl(url, story)}
            viewport={viewports[on]}
            frame={frames[on]}
            onPointer={(inside) => {
              if (inside) pointedAt.current = on;
              else if (pointedAt.current === on) pointedAt.current = null;
            }}
            onScale={(scale) => setScales((known) => (known[on] === scale ? known : { ...known, [on]: scale }))}
          >
            {noting?.about === on && noting.ready && (
              <div className="selfie-live-overlay selfie-stack" {...drawing}>
                {noting.shot !== null && <img draggable={false} src={noting.shot.url} alt={`${story}, ${on}, as it was`} />}
                <NoteBoxes notes={[]} drawn={drawn} size={viewports[on]} />
              </div>
            )}
          </StoryFrame>
          {feedback !== undefined && (
            <div className="selfie-live-actions">
              {noting?.about === on ? (
                <Text className="selfie-muted selfie-small" data-pending={noting.ready ? undefined : ""}>
                  {!noting.ready
                    ? "Capturing it as it is…"
                    : noting.shot?.asked
                      ? "Held as it was once your browser let it be captured, which may have ended a hover. To capture it again, cancel and press R. Drag on it to point to a region."
                      : noting.shot !== null
                        ? "Held as it was, for your notes. Drag on it to point to a region."
                        : isHosted
                          ? "The cloud keeps no capture, so your notes say what its page said. Drag on it to point to a region."
                          : "This browser can't capture it, or wasn't allowed to, so your notes say what its page said. Drag on it to point to a region."}
                </Text>
              ) : (
                <Button size="small" variant="invisible" leadingVisual={XIcon} onClick={() => start(on)} disabled={noting !== null}>
                  Reject as it is now
                </Button>
              )}
              {noting?.about === on && problem !== null && <Text className="selfie-small selfie-live-problem">{problem}</Text>}
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <div className="selfie-live">
      <Button aria-expanded={open} leadingVisual={open ? ChevronDownIcon : ChevronRightIcon} trailingVisual={() => <Keys keys="l" />} onClick={onToggle}>
        Live stories
      </Button>
      {open && (
        <>
          <Text as="p" className="selfie-muted">
            These run for real, so time and animation aren&apos;t frozen as they are in an image. Once you click in one, keys go to the story.
            {feedback !== undefined && <> To reject one as it is, point at it and press <Keys keys="r" />, or once keys go to it, pick Reject as it is now under it.</>}
          </Text>
          <div className="selfie-live-sides">
            {sideOf("golden", golden, row.state === "added" ? "An added story has no golden." : "The golden's built Storybook wasn't kept.")}
            {sideOf("current", current, "A removed story isn't in this batch.")}
          </div>
        </>
      )}
      {noting?.ready && (
        <RejectionWindow
          story={story}
          live
          words={rejects ? undefined : GOLDEN_WORDS}
          notes={(feedback?.notes ?? []).filter((note) => (rejects ? isOnImageOf(note, row) : note.story === story && note.imageHash === row.goldenHash))}
          movesOn={rejects && (movesOn ?? false)}
          writing={writing}
          onSave={save}
          onNext={() => {
            stop();
            if (rejects) onRejected?.();
          }}
          onCancel={stop}
        />
      )}
    </div>
  );
}
