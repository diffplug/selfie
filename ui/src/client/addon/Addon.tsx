// Notes on the story a running Storybook shows, as it is: the button and shelf in the corner, and while one's being
// written, the story held still under what's drawn on it.
import { CommentIcon } from "@primer/octicons-react";
import { Button, Text } from "@primer/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StorybookNote } from "../../shared/addon.ts";
import { liveBoxReportOf, liveStateOf, type LiveState } from "../../shared/live-story.ts";
import { askLiveStory, shootLiveStory } from "../askLiveStory.ts";
import type { Capture } from "../capture.ts";
import { Shelf } from "../Feedback.tsx";
import { Keys } from "../Keys.tsx";
import { NoteBoxes, type Size } from "../NoteBoxes.tsx";
import { RejectionWindow } from "../RejectionWindow.tsx";
import { useDrawnBox } from "../useDrawnBox.ts";
import { keepCapture, useStorybookNotes } from "./notes.ts";
import { BEGIN_KEYS, currentStory, onBeginKeys, previewFrame, storyHref, urlValue, useCurrentStory } from "./storybook.ts";

/** A note being begun: what the story was, and what it showed, kept while notes are written on it. */
interface Noting {
  readonly story: string;
  readonly viewport: Size;
  readonly args: string | null;
  readonly globals: string | null;
  /** Its capture and what its page said are in, which nothing may show over the story before. */
  readonly ready: boolean;
  readonly shot: (Capture & { readonly url: string }) | null;
  readonly state: LiveState | null;
}

/** Where the story's frame is on screen, followed for as long as something's over it, however Storybook moves it. */
function useFrameRect(following: boolean): DOMRect | null {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    if (!following) return;
    let next = 0;
    const look = () => {
      const now = previewFrame()?.getBoundingClientRect() ?? null;
      setRect((was) => (was !== null && now !== null && was.x === now.x && was.y === now.y && was.width === now.width && was.height === now.height ? was : now));
      next = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(next);
  }, [following]);
  return following ? rect : null;
}

/** The largest place of this shape in the frame, centered across it, since the frame may have changed size since. */
function heldIn(rect: DOMRect, { width, height }: Size) {
  const scale = Math.min(rect.width / width, rect.height / height);
  return { scale, style: { left: (rect.width - width * scale) / 2, top: 0, width: width * scale, height: height * scale } };
}

/** Longer than a capture takes, so by now the browser is asking, or never will. */
const ASKING_MS = 1000;

function Capturing({ onSkip }: { readonly onSkip: () => void }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setAsking(true), ASKING_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="selfie-addon-begin selfie-addon-waiting" role="status">
      {!asking ? (
        <Text className="selfie-small">Capturing the story…</Text>
      ) : (
        <div className="selfie-addon-asking">
          <Text className="selfie-small">If your browser is asking to see this tab, allow it, so your agent gets a picture of the story.</Text>
          <Button size="small" onClick={onSkip}>
            Write without a picture
          </Button>
        </div>
      )}
    </div>
  );
}

export function Addon() {
  const feedback = useStorybookNotes();
  const showing = useCurrentStory();
  const [noting, setNoting] = useState<Noting | null>(null);
  // Which note was begun last, so what an earlier one captured is dropped.
  const begun = useRef(0);
  // The capture the store has, so each note on it after the first needs nothing sent.
  const kept = useRef<{ readonly shot: Capture; readonly hash: string } | null>(null);
  // Goes on without the capture being waited for, as when a browser's question is missed, or never comes.
  const skip = useRef<() => void>(() => undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const writing = useRef<HTMLTextAreaElement>(null);
  const rect = useFrameRect(noting?.ready === true);
  const place = noting === null || rect === null ? null : heldIn(rect, noting.viewport);
  const { drawn, clear: clearDrawn, handlers: drawing } = useDrawnBox({
    story: noting?.story ?? "",
    cssPixels: place?.scale ?? 1,
    size: noting?.viewport,
    onDrawn: () => writing.current?.focus(),
  });

  const stop = () => {
    begun.current++;
    kept.current = null;
    clearDrawn();
    setProblem(null);
    setNoting((was) => {
      if (was?.shot) URL.revokeObjectURL(was.shot.url);
      return null;
    });
  };

  const start = () => {
    const frame = previewFrame();
    const story = currentStory();
    const page = frame?.contentWindow;
    if (noting !== null || frame === null || page == null || story === null) return;
    const mine = ++begun.current;
    const viewport = { width: page.innerWidth, height: page.innerHeight };
    // Storybook's own zoom.
    const zoom = frame.getBoundingClientRect().width / viewport.width;
    // At once, as someone asks, since a browser asks to capture only then.
    const { shot: capturing, said } = shootLiveStory(frame, frame);
    const shooting = Promise.race([capturing, new Promise<null>((resolve) => (skip.current = () => resolve(null)))]);
    setNoting({ story, viewport, args: urlValue("args"), globals: urlValue("globals"), ready: false, shot: null, state: null });
    void shooting.then(async (shot) => [shot, await said()] as const).then(([shot, answer]) => {
      if (begun.current !== mine) return;
      // As it was captured, since a browser that asked first may have resized the page, to say it's being captured.
      const captured = shot === null ? viewport : { width: Math.round(shot.shown.width / zoom), height: Math.round(shot.shown.height / zoom) };
      setNoting((was) => was && { ...was, viewport: captured, ready: true, shot: shot === null ? null : { ...shot, url: URL.createObjectURL(shot.png) }, state: liveStateOf(answer?.state) });
    });
  };
  const latest = useRef(start);
  latest.current = start;
  useEffect(() => onBeginKeys(() => latest.current()), []);

  const save = async (text: string) => {
    if (noting === null || !noting.ready) return;
    const { story, viewport, args, globals, shot, state } = noting;
    const box = drawn;
    const frame = previewFrame();
    // Of the story the note's on, which Storybook may have gone on from.
    const asking = box === null || frame === null || currentStory() !== story ? null : askLiveStory(frame, { ask: "box", box });
    let capture: StorybookNote["live"]["capture"] = null;
    if (shot !== null) {
      try {
        const hash = kept.current?.shot === shot ? kept.current.hash : await keepCapture(shot.png);
        kept.current = { shot, hash };
        capture = { hash, width: shot.width, height: shot.height };
      } catch (error) {
        setProblem(`The capture couldn't be kept, so this note has none: ${(error as Error).message}`);
      }
    }
    const inBox = liveBoxReportOf((await asking)?.box);
    await feedback.add({ story, text, live: { viewport, box, capture, report: state === null ? null : { ...state, inBox }, args, globals } });
    clearDrawn();
  };

  const held =
    noting?.shot == null
      ? "Your browser didn't capture it, so your notes say what its page said."
      : noting.shot.asked
        ? "It's held as it was once your browser let it be captured, which may have ended a hover. To capture it again, cancel and begin another."
        : "It's held as it was.";
  return (
    <>
      {noting?.ready && rect !== null && place !== null && (
        <div className="selfie-addon-held" data-captured={noting.shot !== null || undefined} style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}>
          <div className="selfie-stack" style={place.style} {...drawing}>
            {noting.shot !== null && <img draggable={false} src={noting.shot.url} alt={`${noting.story}, as it was`} />}
            <NoteBoxes notes={[]} drawn={drawn} size={noting.viewport} />
          </div>
        </div>
      )}
      {noting?.ready && (
        <RejectionWindow
          story={noting.story}
          words={{ title: "Note on", hint: `Tell your agent what's wrong. You can point to a region by dragging on the story. ${problem ?? held}` }}
          notes={feedback.notes.filter(({ story }) => story === noting.story)}
          movesOn={false}
          writing={writing}
          onSave={save}
          onNext={stop}
          onCancel={stop}
        />
      )}
      <div className="selfie-addon-dock">
        {noting === null
          ? showing !== null && (
              <Button className="selfie-addon-begin" size="small" leadingVisual={CommentIcon} trailingVisual={() => <Keys keys={BEGIN_KEYS} />} onClick={start}>
                Note for agent
              </Button>
            )
          : !noting.ready && (
              <Capturing onSkip={() => skip.current()} />
            )}
        <Shelf feedback={feedback} pending={feedback.notes} current={showing} storyHref={storyHref} onDeleteAll={() => feedback.removeAll(feedback.notes)} />
      </div>
    </>
  );
}
