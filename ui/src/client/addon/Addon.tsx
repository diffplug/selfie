// Notes on the story a running Storybook shows, as it is: the button and shelf in the corner, and while one's being
// written, the story held still under what's drawn on it.
import { CommentIcon } from "@primer/octicons-react";
import { Button, Text } from "@primer/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Shelf } from "../Feedback.tsx";
import { Keys } from "../Keys.tsx";
import type { Size } from "../../shared/lineup.ts";
import { NoteBoxes } from "../NoteBoxes.tsx";
import { RejectionWindow } from "../RejectionWindow.tsx";
import { useDrawnBox } from "../useDrawnBox.ts";
import { useLiveNote } from "../useLiveNote.ts";
import { keepCapture, useStorybookNotes } from "./notes.ts";
import { BEGIN_KEYS, currentStory, onBeginKeys, previewFrame, storyHref, urlValue, useCurrentStory } from "./storybook.ts";

/** What a note's begun on: the story, as Storybook showed it. */
interface Showing {
  readonly story: string;
  readonly viewport: Size;
  readonly args: string | null;
  readonly globals: string | null;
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
  const { noting, problem, begin, stop: stopNoting, record, skip } = useLiveNote<Showing>(keepCapture);
  const on = noting?.about ?? null;
  const writing = useRef<HTMLTextAreaElement>(null);
  const rect = useFrameRect(noting?.ready === true);
  const place = on === null || rect === null ? null : heldIn(rect, on.viewport);
  const { drawn, clear: clearDrawn, handlers: drawing } = useDrawnBox({
    story: on?.story ?? "",
    cssPixels: place?.scale ?? 1,
    size: on?.viewport,
    onDrawn: () => writing.current?.focus(),
  });

  const stop = () => {
    stopNoting();
    clearDrawn();
  };

  const start = () => {
    const frame = previewFrame();
    const story = currentStory();
    const page = frame?.contentWindow;
    if (noting !== null || frame === null || page == null || story === null) return;
    const viewport = { width: page.innerWidth, height: page.innerHeight };
    // Storybook's own zoom.
    const zoom = frame.getBoundingClientRect().width / viewport.width;
    const about = { story, viewport, args: urlValue("args"), globals: urlValue("globals") };
    // As it was captured, since a browser that asked first may have resized the page, to say it's being captured.
    begin(about, frame, frame, ({ shown }) => ({ ...about, viewport: { width: Math.round(shown.width / zoom), height: Math.round(shown.height / zoom) } }));
  };
  const latest = useRef(start);
  latest.current = start;
  useEffect(() => onBeginKeys(() => latest.current()), []);

  const save = async (text: string) => {
    if (on === null || !noting?.ready) return;
    const { story, viewport, args, globals } = on;
    // Of the story the note's on, which Storybook may have gone on from.
    const said = await record(currentStory() === story ? previewFrame() : null, drawn);
    await feedback.add({ story, text, live: { viewport, box: drawn, ...said, args, globals } });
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
      {noting?.ready && on !== null && rect !== null && place !== null && (
        <div className="selfie-addon-held" data-captured={noting.shot !== null || undefined} style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}>
          <div className="selfie-stack" style={place.style} {...drawing}>
            {noting.shot !== null && <img draggable={false} src={noting.shot.url} alt={`${on.story}, as it was`} />}
            <NoteBoxes notes={[]} drawn={drawn} size={on.viewport} />
          </div>
        </div>
      )}
      {noting?.ready && on !== null && (
        <RejectionWindow
          story={on.story}
          words={{ title: "Note on", hint: `Tell your agent what's wrong. You can point to a region by dragging on the story. ${problem ?? held}` }}
          notes={feedback.notes.filter(({ story }) => story === on.story)}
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
              <Capturing onSkip={skip} />
            )}
        <Shelf feedback={feedback} pending={feedback.notes} current={showing} storyHref={storyHref} onDeleteAll={() => feedback.removeAll(feedback.notes)} />
      </div>
    </>
  );
}
