// What's on its way to an agent, on every screen: the shelf of notes, and how to hand them over.
import { ChevronDownIcon, ChevronUpIcon, TrashIcon } from "@primer/octicons-react";
import { Banner, Button, CounterLabel, Dialog, IconButton, Stack, Text } from "@primer/react";
import { useEffect, useState, type MouseEvent } from "react";
import type { Note } from "../shared/api.ts";
import type { FeedbackState } from "./hooks.ts";
import { AppLink, batchPath, navigate, storyPath } from "./router.tsx";
import { ActionFailedBanner } from "./ActionFailure.tsx";
import { flashNote, NoteRow } from "./hoveredNote.tsx";

/** What to paste into an agent, for when the browser wouldn't copy it, so someone can copy it themselves. */
function CopyDialog({ text, onClose }: { readonly text: string; readonly onClose: () => void }) {
  return (
    <Dialog title="Copy this into your agent" onClose={onClose} width="xlarge" footerButtons={[{ buttonType: "primary", content: "Done", onClick: onClose }]}>
      <Text as="p" className="selfie-muted">
        The browser wouldn't copy it, so it's selected here for you to copy.
      </Text>
      <textarea className="selfie-copy-text" aria-label="Text for your agent" readOnly rows={12} value={text} onFocus={(event) => event.target.select()} autoFocus />
    </Dialog>
  );
}

/** How long "Copied" says so, as what to do with it fades. */
const COPIED_MS = 4000;

/**
 * Copies the pending notes for an agent straight to the clipboard, and says so on the button, with what to do next
 * beside it, fading. Only if the browser won't copy does it show the text, for someone to copy themselves.
 */
function CopyAll({ pending, send }: { readonly pending: readonly Note[]; readonly send: FeedbackState["send"] }) {
  // Counts each copy, so the fading starts again on another.
  const [copies, setCopies] = useState(0);
  const [copied, setCopied] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const done = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(done);
  }, [copied, copies]);
  const copy = async () => {
    const text = await send("copy", pending);
    if (text === null) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopies((count) => count + 1);
      setCopied(true);
    } catch {
      setRefused(text);
    }
  };
  return (
    <>
      {copied && (
        <span key={copies} className="selfie-shelf-copied selfie-muted" role="status">
          Paste it to your agent
        </span>
      )}
      <Button variant="primary" disabled={pending.length === 0} onClick={() => void copy()}>
        {copied ? "Copied" : "Copy all"}
      </Button>
      {refused !== null && <CopyDialog text={refused} onClose={() => setRefused(null)} />}
    </>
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
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // A frame on, since the first note saved is what puts the shelf up.
  requestAnimationFrame(() => fly(from, text));
}

function fly(from: DOMRect, text: string): void {
  const to = document.querySelector(SHELF_SELECTOR)?.getBoundingClientRect();
  if (to === undefined) return;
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
  const [open, setOpen] = useOpen();
  const agentWaiting = view?.agentWaiting ?? false;
  if (pending.length === 0 && !agentWaiting && error === null) return null;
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
              {/* In the order each story was first written on, so the list doesn't jump about as notes come and go. */}
              {[...Map.groupBy(pending, ({ story }) => story)].map(([story, notes]) => {
                const here = story === current;
                return (
                  <li key={story} data-here={here || undefined}>
                    {here ? (
                      <span>
                        <strong>{story}</strong> <span className="selfie-muted selfie-small">on screen</span>
                      </span>
                    ) : (
                      <AppLink href={storyHref(story)}>{story}</AppLink>
                    )}
                    <ul className="selfie-shelf-notes">
                      {notes.map(({ id, text: said }) => (
                        // Clicking one shows where it is: going to its story if that's not on screen, and flashing its box.
                        <NoteRow
                          key={id}
                          id={id}
                          onClick={() => {
                            if (!here) navigate(storyHref(story));
                            flashNote(id);
                          }}
                        >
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
                        </NoteRow>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          )}
          {error !== null && <ActionFailedBanner error={error} onDismiss={clearError} />}
          <Stack direction="horizontal" align="center" justify="end" gap="condensed">
            {agentWaiting ? (
              <Button variant="primary" disabled={pending.length === 0} onClick={() => void send("agent", pending)}>
                Send to agent
              </Button>
            ) : (
              <CopyAll pending={pending} send={send} />
            )}
          </Stack>
        </div>
      )}
    </section>
  );
}
