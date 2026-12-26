// What's on its way to an agent, on every screen: the shelf of notes, and how to hand them over.
import { ChevronDownIcon, ChevronUpIcon, TrashIcon } from "@primer/octicons-react";
import { Banner, Button, CounterLabel, Dialog, IconButton, Stack, Text } from "@primer/react";
import { useEffect, useState, type CSSProperties, type MouseEvent } from "react";
import type { NoteBase } from "../shared/api.ts";
import type { ShelfNotes } from "./keptNotes.ts";
import { kept, useKept } from "./kept.ts";
import { pageOverlay, pageRoot } from "./pageRoot.ts";
import { AppLink, batchPath, navigate, storyPath } from "./router.tsx";
import { ErrorText } from "./ActionFailure.tsx";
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

/** How long "Copied" says so, with what to do next beside it, which `selfie-shelf-copied` fades at the end of. */
const COPIED_MS = 4000;

/**
 * Copies the pending notes for an agent straight to the clipboard, and says so on the button, with what to do next
 * beside it for a while. Only if the browser won't copy does it show the text, for someone to copy themselves.
 */
function CopyAll<N extends NoteBase>({ pending, textFor, onCopied }: { readonly pending: readonly N[]; readonly textFor: ShelfNotes<N>["textFor"]; readonly onCopied?: () => void }) {
  // When it last copied, so copying again starts the wait again, or null once that's done.
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    if (copiedAt === null) return;
    const done = setTimeout(() => setCopiedAt(null), COPIED_MS);
    return () => clearTimeout(done);
  }, [copiedAt]);
  const copy = async () => {
    const text = textFor(pending);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAt(Date.now());
      onCopied?.();
    } catch {
      setRefused(text);
    }
  };
  return (
    <>
      {copiedAt !== null && (
        <span key={copiedAt} className="selfie-shelf-copied selfie-muted" role="status" style={{ "--selfie-copied-for": `${COPIED_MS}ms` } as CSSProperties}>
          Paste it to your agent
        </span>
      )}
      <Button variant="primary" disabled={pending.length === 0} onClick={() => void copy()}>
        {copiedAt === null ? "Copy all" : "Copied"}
      </Button>
      {refused !== null && <CopyDialog text={refused} onClose={() => setRefused(null)} />}
    </>
  );
}

/**
 * When something's been recorded from this folder since. It offers to go there, and never goes by
 * itself, so an image can't change while someone is looking at it.
 */
export function NewerBatchBanner({ latestBatchId, batchId, story }: { readonly latestBatchId: string | null; readonly batchId: string; readonly story: string | null }) {
  if (latestBatchId === null || latestBatchId === batchId) return null;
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

/** How long it takes to get there, which is how long the shelf's count waits before it says one landed. */
const FLIGHT_MS = 300;

/**
 * Shows a note leaving where it was written for the shelf, so someone sees where it went. Only a picture of it, which
 * is gone when it lands, and nothing at all for someone who asked for less motion.
 */
export function flyToShelf(from: DOMRect, text: string): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // A frame on, since the first note saved is what puts the shelf up. It lands on the shelf's title.
  requestAnimationFrame(() => {
    const to = pageRoot().querySelector(".selfie-shelf-title")?.getBoundingClientRect();
    if (to === undefined) return;
    const note = document.createElement("div");
    note.className = "selfie-note-flying";
    note.textContent = text;
    Object.assign(note.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
    pageOverlay().append(note);
    const [dx, dy] = [to.left + to.width / 2 - (from.left + from.width / 2), to.top + to.height / 2 - (from.top + from.height / 2)];
    note
      .animate(
        [
          { transform: "none", opacity: 1 },
          { transform: `translate(${dx}px, ${dy}px) scale(0.15)`, opacity: 0.2 },
        ],
        // It's on screen the whole way, so it eases at both ends.
        { duration: FLIGHT_MS, easing: "cubic-bezier(0.4, 0, 0.6, 1)" },
      )
      .finished.finally(() => note.remove());
  });
}

/**
 * The notes waiting for an agent, on every screen: a toast at the bottom right, which opens to list them, and copies
 * them. Open or not, it says when one wasn't kept. Nothing at all with no notes, so a person who isn't using an agent
 * never sees it.
 */
export function Shelf<N extends NoteBase>({
  feedback,
  pending,
  current,
  storyHref,
  onDeleteAll,
}: {
  readonly feedback: ShelfNotes<N>;
  readonly pending: readonly N[];
  /** The story on screen, whose notes are on the image there, or null on a list. */
  readonly current: string | null;
  readonly storyHref: (story: string) => string;
  /** Deletes every note, where nothing else says one's been acted on. Offered once exactly these have been copied. */
  readonly onDeleteAll?: () => Promise<void>;
}) {
  const { error, clearError, textFor, remove } = feedback;
  // Whether the list was last left open, which is only a convenience, so one not kept is just closed next time.
  const open = useKept(OPEN_KEY) === "1";
  const [copied, setCopied] = useState<string | null>(null);
  const listed = pending.map(({ at }) => at).join();
  if (pending.length === 0 && error === null) return null;
  return (
    <section className="selfie-shelf" aria-label="Notes to send to agent">
      <button type="button" className="selfie-shelf-title" aria-expanded={open} onClick={() => void kept.change(OPEN_KEY, () => (open ? null : "1"))}>
        {open ? <ChevronDownIcon /> : <ChevronUpIcon />}
        <strong>Notes to send to agent</strong>
        <CounterLabel key={pending.length} className="selfie-shelf-count" style={{ animationDelay: `${FLIGHT_MS}ms` }}>
          {pending.length}
        </CounterLabel>
      </button>
      {(open || error !== null) && (
        <div className="selfie-shelf-body">
          {open && pending.length > 0 && (
            <ul className="selfie-shelf-stories">
              {/* In the order each story was first written on, so the list doesn't jump about as notes come and go. */}
              {[...Map.groupBy(pending, ({ story }) => story)].map(([story, notes]) => {
                const here = story === current;
                return (
                  <li key={story} data-here={here || undefined} aria-current={here || undefined}>
                    {here ? (
                      <strong>{story}</strong>
                    ) : (
                      <AppLink href={storyHref(story)}>{story}</AppLink>
                    )}
                    <ul className="selfie-shelf-notes">
                      {notes.map((note) => (
                        // Clicking one shows where it is: going to its story if that's not on screen, and flashing its box.
                        <NoteRow
                          key={note.id}
                          id={note.id}
                          onClick={() => {
                            if (!here) navigate(storyHref(story));
                            flashNote(note.id);
                          }}
                        >
                          <Text className="selfie-shelf-note-text">
                            {note.live !== undefined && onDeleteAll === undefined && <span className="selfie-muted">Live: </span>}
                            {note.text}
                          </Text>
                          <IconButton
                            className="selfie-shelf-delete"
                            icon={TrashIcon}
                            aria-label={`Delete note ${note.id}`}
                            size="small"
                            variant="invisible"
                            onClick={(event: MouseEvent) => {
                              event.stopPropagation();
                              void remove(note);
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
          {error !== null && <Banner variant="critical" title="That wasn't kept, so it lasts only as long as this page" description={<ErrorText error={error} />} onDismiss={clearError} />}
          {open && (
            <Stack direction="horizontal" align="center" justify="end" gap="condensed">
              {onDeleteAll !== undefined && pending.length > 0 && copied === listed && (
                <Button variant="invisible" leadingVisual={TrashIcon} onClick={() => void onDeleteAll()}>
                  Delete all
                </Button>
              )}
              <CopyAll pending={pending} textFor={textFor} onCopied={() => setCopied(listed)} />
            </Stack>
          )}
        </div>
      )}
    </section>
  );
}
