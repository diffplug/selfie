// What's on its way to an agent, on every screen: the shelf of notes, and how to hand them over.
import { ChevronDownIcon, ChevronUpIcon, TrashIcon } from "@primer/octicons-react";
import { Banner, Button, CounterLabel, Dialog, IconButton, Stack, Text } from "@primer/react";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { Note } from "../shared/api.ts";
import type { FeedbackState } from "./hooks.ts";
import { AppLink, batchPath, navigate, storyPath } from "./router.tsx";
import { ActionFailedBanner } from "./ActionFailure.tsx";
import { flashNote, pointsAt, useHoveredNote } from "./hoveredNote.ts";

function CopyDialog({ text, onClose }: { readonly text: string; readonly onClose: () => void }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => {
        // A browser may refuse, so leave it ready for someone to copy themselves.
        setCopied(false);
        area.current?.select();
      },
    );
  };
  useEffect(copy, [text]);
  return (
    <Dialog
      title={copied === true ? "Copied. Paste it into your agent" : "Copy this into your agent"}
      onClose={onClose}
      width="xlarge"
      footerButtons={[
        { buttonType: "default", content: "Copy again", onClick: copy },
        { buttonType: "primary", content: "Done", onClick: onClose },
      ]}
    >
      {copied === false && (
        <Text as="p" className="selfie-muted">
          The browser wouldn't copy it, so it's selected here for you to copy.
        </Text>
      )}
      <textarea ref={area} className="selfie-copy-text" aria-label="Text for your agent" readOnly rows={12} value={text} />
    </Dialog>
  );
}

/**
 * When something's been recorded from this folder since. It offers to go there, and never goes by
 * itself, so an image can't change while someone is looking at it.
 */
export function NewerBatchBanner({ latestBatchId, batchId, story }: { readonly latestBatchId: string | null | undefined; readonly batchId: string; readonly story: string | null }) {
  if (latestBatchId === null || latestBatchId === undefined || latestBatchId === batchId) return null;
  return (
    <div className="selfie-newer-batch">
      <Banner
        variant="info"
        title="This isn't the newest batch from this folder"
        description={
          <AppLink inline href={story === null ? batchPath(latestBatchId) : storyPath(latestBatchId, story, "")}>
            Go to the newest{story === null ? "" : ", on this story"}
          </AppLink>
        }
      />
    </div>
  );
}

const OPEN_KEY = "selfie:notes-open";

/** Whether this browser last left the list open, which is only a convenience, so a refused storage just forgets. */
function useOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const change = (next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      // Not kept, which only means it's closed next time.
    }
  };
  return [open, change];
}

/** Where a note just saved goes, which a page shows it going to. */
const SHELF_SELECTOR = ".selfie-shelf-title";

/**
 * Shows a note leaving where it was written for the shelf, so someone sees where it went. Only a picture of it, which
 * is gone when it lands, and nothing at all for someone who asked for less motion.
 */
export function flyToShelf(from: DOMRect, text: string): void {
  const to = document.querySelector(SHELF_SELECTOR)?.getBoundingClientRect();
  if (to === undefined || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const note = document.createElement("div");
  note.className = "selfie-note-flying";
  note.textContent = text;
  Object.assign(note.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
  document.body.append(note);
  const [dx, dy] = [to.left + to.width / 2 - (from.left + from.width / 2), to.top + to.height / 2 - (from.top + from.height / 2)];
  note
    .animate(
      [
        { transform: "none", opacity: 1 },
        { transform: `translate(${dx}px, ${dy}px) scale(0.15)`, opacity: 0.2 },
      ],
      { duration: 450, easing: "cubic-bezier(0.4, 0, 0.6, 1)" },
    )
    .finished.finally(() => note.remove());
}

/**
 * The notes waiting for an agent, on every screen: a toast at the bottom right, which opens to list them, and hands
 * them over. Nothing at all with no notes and no agent waiting, so a person who isn't using an agent never sees it.
 */
/** Notes by story, in the order each story was first written on, so a list doesn't jump about as notes come and go. */
function byStory(notes: readonly Note[]): readonly (readonly [string, readonly Note[]])[] {
  const stories = new Map<string, Note[]>();
  for (const note of notes) stories.set(note.story, [...(stories.get(note.story) ?? []), note]);
  return [...stories];
}

export function Shelf({
  feedback,
  pending,
  current,
  storyHref,
}: {
  readonly feedback: FeedbackState;
  readonly pending: readonly Note[];
  /** The story on screen, whose notes are on the image there, or null on a list. */
  readonly current: string | null;
  readonly storyHref: (story: string) => string;
}) {
  const { view, error, clearError, send, remove } = feedback;
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useOpen();
  const agentWaiting = view?.agentWaiting ?? false;
  const hovered = useHoveredNote();
  if (pending.length === 0 && !agentWaiting && error === null && text === null) return null;
  return (
    <section className="selfie-shelf" aria-label="Notes to send to agent">
      <button type="button" className="selfie-shelf-title" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDownIcon /> : <ChevronUpIcon />}
        <strong>Notes to send to agent</strong>
        <CounterLabel key={pending.length} className="selfie-shelf-count">
          {pending.length}
        </CounterLabel>
        {agentWaiting && <span className="selfie-shelf-waiting">Your agent is waiting</span>}
      </button>
      {open && (
        <div className="selfie-shelf-body">
          {pending.length === 0 ? (
            <Text as="p" className="selfie-muted selfie-small">
              Your agent is waiting for notes. Reject a story to write some.
            </Text>
          ) : (
            <ul className="selfie-shelf-stories">
              {byStory(pending).map(([story, notes]) => {
                const here = story === current;
                return (
                  <li key={story} data-here={here || undefined}>
                    {here ? (
                      <span className="selfie-shelf-story">
                        <strong>{story}</strong> <span className="selfie-muted selfie-small">on screen</span>
                      </span>
                    ) : (
                      <AppLink className="selfie-shelf-story" href={storyHref(story)}>
                        {story}
                      </AppLink>
                    )}
                    <ul className="selfie-shelf-notes">
                      {notes.map(({ id, text: said }) => (
                        // Clicking one shows where it is: going to its story if that's not on screen, and flashing its box.
                        <li
                          key={id}
                          data-hovered={id === hovered || undefined}
                          {...pointsAt(id)}
                          onClick={() => {
                            if (!here) navigate(storyHref(story));
                            flashNote(id);
                          }}
                        >
                          <span className="selfie-note-tag">Note {id}</span>
                          <Text className="selfie-shelf-note-text">{said}</Text>
                          <IconButton
                            className="selfie-shelf-delete"
                            icon={TrashIcon}
                            aria-label={`Delete note ${id}`}
                            size="small"
                            variant="invisible"
                            onClick={(event: MouseEvent) => {
                              event.stopPropagation();
                              void remove(id);
                            }}
                          />
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          )}
          {error !== null && <ActionFailedBanner error={error} onDismiss={clearError} />}
          <Stack direction="horizontal" justify="end">
            {agentWaiting ? (
              <Button variant="primary" disabled={pending.length === 0} onClick={() => void send("agent", pending)}>
                Send to agent
              </Button>
            ) : (
              <Button variant="primary" disabled={pending.length === 0} onClick={() => void send("copy", pending).then(setText)}>
                Copy all
              </Button>
            )}
          </Stack>
        </div>
      )}
      {text !== null && <CopyDialog text={text} onClose={() => setText(null)} />}
    </section>
  );
}
