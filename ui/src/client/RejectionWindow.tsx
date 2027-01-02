// The window Reject opens, to tell an agent what's wrong with a story in one or more notes: it floats along the top of
// the page, clear of the images, and can be dragged anywhere.
import { GrabberIcon } from "@primer/octicons-react";
import { Button, Stack, Text, Textarea } from "@primer/react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { NoteBase } from "../shared/api.ts";
import { flyToShelf } from "./Feedback.tsx";
import { useHoldHotkeys } from "./hooks.ts";
import { NoteRow } from "./hoveredNote.tsx";
import { Keys } from "./Keys.tsx";

interface Place {
  readonly left: number;
  readonly top: number;
}

/** Keeps the title bar on screen, so a window dragged too far can always be dragged back. */
function clamp({ left, top }: Place, width: number): Place {
  const grip = 48;
  return { left: Math.min(Math.max(left, grip - width), window.innerWidth - grip), top: Math.min(Math.max(top, 0), window.innerHeight - grip) };
}

/** Where the window is: its own place along the top until it's dragged, then wherever it was dropped. */
function useDragged() {
  const [place, setPlace] = useState<Place | null>(null);
  // The one pointer dragging it, so a second finger put down meanwhile neither takes it over nor drops it.
  // Only a second finger is refused: a lone press always starts a drag, even if the last one's end never came.
  const from = useRef<{ readonly pointer: number; readonly x: number; readonly y: number; readonly at: Place; readonly width: number } | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    // The title's own buttons still click.
    if ((from.current !== null && !event.isPrimary) || event.button !== 0 || (event.target as HTMLElement).closest("button") !== null) return;
    const window = event.currentTarget.parentElement!.getBoundingClientRect();
    from.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, at: { left: window.left, top: window.top }, width: window.width };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const start = from.current;
    if (start?.pointer !== event.pointerId) return;
    setPlace(clamp({ left: start.at.left + event.clientX - start.x, top: start.at.top + event.clientY - start.y }, start.width));
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    if (from.current?.pointer === event.pointerId) from.current = null;
  };
  return { place, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp } };
}

export interface RejectionWindowProps {
  readonly story: string;
  /** It's for notes on the story's live story, as it was when they were begun. */
  readonly live?: boolean;
  /** What it says of itself where a note rejects nothing, as in Storybook. */
  readonly words?: { readonly title: string; readonly hint: string };
  /** This story's pending notes on the image showing, which make it rejected, so with one, an empty box is done with. */
  readonly notes: readonly Pick<NoteBase, "id" | "text">[];
  /** There's a next change to go to. */
  readonly movesOn: boolean;
  /** Done once the page has the note, which empties the box for another. */
  readonly onSave: (text: string) => Promise<void>;
  /** Done with this story, which has at least one note. */
  readonly onNext: () => void;
  /** Rejecting nothing after all, with no note written. */
  readonly onCancel: () => void;
  readonly writing?: RefObject<HTMLTextAreaElement | null>;
  /** The corner it opens in where the image fills the page, and there's nowhere clear of it. */
  readonly corner?: "left" | "right" | undefined;
}

export function RejectionWindow({ story, live = false, words, notes, movesOn, onSave, onNext, onCancel, writing, corner }: RejectionWindowProps) {
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const own = useRef<HTMLTextAreaElement>(null);
  const box = writing ?? own;
  const { place, handlers } = useDragged();
  const empty = text.trim() === "";
  // Or a key could leave the story, and the note with it.
  useHoldHotkeys(!empty);
  const noted = notes.length > 0;
  const save = async () => {
    if (saving || empty) return;
    setSaving(true);
    const from = box.current?.getBoundingClientRect();
    await onSave(text);
    if (from !== undefined) flyToShelf(from, text);
    setText("");
    setSaving(false);
  };
  // What leaves the window: never with a note unsaved, so nothing written is lost.
  const leave = noted ? onNext : onCancel;
  // The page's, so they work wherever its focus is, as on an image just drawn on.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!event.shiftKey) void save();
      else if (empty && noted) onNext();
    } else if (event.key === "Escape") {
      if (empty && !noted) onCancel();
      else {
        // Its own first target, since from outside a shadow root it reads as the root's host.
        const target = event.composedPath()[0];
        if (target instanceof HTMLElement) target.blur();
      }
    }
  };
  const keys = useRef(onKeyDown);
  keys.current = onKeyDown;
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keys.current(event);
    // On the way down, since the addon stops its own keys on the way up, before Storybook's shortcuts have them.
    document.addEventListener("keydown", listen, true);
    return () => document.removeEventListener("keydown", listen, true);
  }, []);
  return (
    <section
      className="selfie-rejection-window"
      role="dialog"
      aria-label={words === undefined ? `Rejecting ${story}${live ? ", as it ran" : ""}` : `${words.title} ${story}`}
      data-moved={place === null ? undefined : ""}
      data-corner={corner}
      style={place === null ? undefined : { left: place.left, top: place.top }}
    >
      <header className="selfie-rejection-window-title" {...handlers}>
        <GrabberIcon className="selfie-muted" />
        <strong>{words?.title ?? (live ? "Rejecting as it ran" : "Rejecting")}</strong>
        <span className="selfie-rejection-window-story selfie-muted">{story}</span>
      </header>
      <form
        className="selfie-rejection-window-body"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {noted && (
          <ul className="selfie-feedback-list" aria-label="Notes on this story">
            {notes.map(({ id, text: said }) => (
              <NoteRow key={id} id={id}>
                <span className="selfie-note-preview">{said}</span>
              </NoteRow>
            ))}
          </ul>
        )}
        <Textarea
          aria-label="What's wrong, for your agent"
          ref={box}
          autoFocus
          block
          rows={2}
          resize="vertical"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Text className="selfie-muted selfie-small">{words?.hint ?? <>Tell your agent what's wrong. You can point to a region by dragging on {live ? "the live story" : "the image"}.</>}</Text>
        <Stack direction="horizontal" align="center" justify="end" gap="condensed">
          <Button disabled={!empty} onClick={leave} trailingVisual={() => <Keys keys={noted ? "Mod+Shift+Enter" : "Escape"} />}>
            {!noted ? "Cancel" : movesOn ? "Go to next change" : "Done"}
          </Button>
          <Button type="submit" variant="primary" disabled={saving || empty} trailingVisual={() => <Keys keys="Mod+Enter" onPrimary />}>
            Save note and add another
          </Button>
        </Stack>
      </form>
    </section>
  );
}
