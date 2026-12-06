# Feedback

> How a person tells a coding agent what they see, on the images themselves: by rejecting them, with notes.
>
> - Owns notes, rejecting, the shelf, and sessions. `docs/specs/ui.md` owns the routes and the screens they sit on, and `docs/specs/access.md` who may reach them.

Source of truth: `cli/src/notes.ts`, `ui/src/client/RejectionWindow.tsx`, `ui/src/client/Feedback.tsx`, `ui/src/client/browserNotes.ts`, and `ui/src/shared/notes.ts`; tests in `cli/test/notes.test.ts` and `ui/test/filter.test.ts`, and stories in `Parts/Rejection window`, `Parts/Shelf`, `Pages/Batch`, `Pages/Story/States`, and `Pages/Story/Notes`.

## Sessions

A session is whose notes these are.

- **Must key a local session on the Git worktree's top folder**, so parallel worktrees sharing a store never see or change each other's notes, and a subfolder is the same session as its worktree (rationale).
- **Must keep notes out of the store's schema**, in the project's `store.db` beside `render_keys`, since nothing else needs them to reach D1 yet. Reserved: **Scope: remote-notes**.

## Notes

A note is what's wrong with an image, for an agent to act on.

| Note | Is |
|---|---|
| `id` | A number across the project's store, short enough to say |
| `story` | The story's name, so a note follows it into later batches |
| `batchId` | The batch it was written on |
| `imageHash` | The image it's about, or null for a story with no image, such as one that failed |
| `box` | The part of that image, in its pixels, or null for all of it |
| `text` | What's wrong |
| `author`, `at` | Who wrote it, according to Git, and when |

- **Must let a note be on any story with any state**, not only on one that changed, since most feedback is that something looks wrong (rationale).
- **Must take a note's box from what someone drew on a stacked image, or a zoomed one where it's the story's only image, or else the box around the hunks they selected, or else all of the image**, on whichever image is showing, where the diff image counts as the current one.
- **Must draw a note's box on the image it's about, and on no other**, since a box is only meaningful on the pixels it was drawn on. A note on all of the image is a frame around it.
- **Must name a note the same wherever it's shown, as Note and its `id`, on its chip on the image and in every list, and show both while either is pointed at**, so each note in a list can be found on its image.
- **Must never let a note approve, undo an approval, or block anything.** What blocks doesn't know notes exist (rationale).
- **Must keep no record of whether a note's been handed over**, so copying it again, or sending it again, loses nothing (rationale).
- **Must count a note as pending until a batch rendered after it was written shows its story with another image** (`isActedOn`), and not one that rendered the same image, or didn't render the story. Nothing else closes a note, so an agent's change that moved nothing leaves it pending (rationale). A page goes by the batch it shows, or on every story, each story's newest render. The CLI goes by the session's newest batch.
- **May delete any note.**

## Rejecting

Reject, or `r`, on a story's page opens the rejection window: notes on the image showing, one at a time.

- **Must open the window along the top of the page, clear of the images, and let it be dragged anywhere by its title**, which stays on screen.
- **Must list the notes already on the story's image in the window**, so a second isn't written by mistake.
- **Must save a note and empty the box for another with Save note and add another, or ⌘↵**, and show it going to the shelf.
- **Must offer one way out, greyed out while anything's written, so nothing written is lost: Cancel, or Esc, with no note on the story's image, which rejects nothing, or once there is one, Go to next change, or ⇧⌘↵**, which goes on to the next story if this one takes a decision, as approving does, and otherwise closes.
- **Must open the window when a box is drawn**, and keep the box for the next note saved.
- **Must read a story as rejected while a note is on its very image, and that image isn't approved**, on every page of a batch: the Rejected label and filter, and out of Needs a decision and the way to the undecided. Approving the image ends it, and so does a new image, which the note isn't on.
- **Never store a rejection as a decision**, so it never turns a commit red, blocks a review, or reaches another store (`docs/specs/renders.rationale.md` → A rejection isn't a decision).

## Starting from a Storybook

`selfie` alone (`docs/specs/cli.md` → selfie alone) opens at every story (`docs/specs/ui.md` → Screens). An agent's part is `selfie agent-await-feedback`, then its change, then `selfie render --story <story> --build`.

## The shelf

Every pending note, as a toast at the bottom right of every screen, titled "Notes to send to agent" with their count.

- **Must show nothing of the shelf until there's at least one pending note, or an agent is waiting**, so someone not using an agent never sees any of this.
- **Must open to list the pending notes under their stories, each linked, with the story on screen marked, and each note with what it says and a way to delete it**, which this browser remembers open or not. Choosing a note goes to its story and shows its box.
- **Must offer one button to hand them over: Send to agent while one is waiting, and otherwise Copy all**, which gives text with every pending note.
- **Must copy straight to the clipboard, saying so on the button, and show the text only if the browser refuses**, so copying is one click.
- **Must hand over exactly the notes the shelf lists**, by their ids, so what someone sees is what their agent gets, whichever batch the page goes by.
- **Must show that text as well as copying it**, since a browser can refuse the clipboard.
- **Must never name a path in that text**, since a response never does (`docs/specs/access.md`). It names the folder, and tells the agent to run `selfie notes` there.

`selfie notes` prints `{ folder, notes[] }` of the pending notes, oldest first, where each note is as above, plus `image`.

- **Must give each note's `image` as the path to a PNG with its box drawn just outside what it's about**, or null if it's about no image, so an agent can see what the person saw.

## Waiting for feedback

`selfie agent-await-feedback [--timeout <seconds>]` blocks until the person presses Send to agent, and prints `{ outcome, folder, notes[] }`, with each note the shelf listed as `selfie notes` prints it. Its exit codes are in `docs/specs/cli.md` → Commands.

- **Must say on the shelf while an agent is waiting.**
- **Must write a heartbeat to the store while waiting, and treat one older than 6 seconds as nobody waiting**, so the UI goes back to Copy all within seconds of an agent dying, and never says someone is listening when nobody is (rationale).
- **Must refuse a second one in the same folder**, and let the next one take over from one that's died.
- **Must refuse to send to an agent that's stopped waiting, and send nothing**, so a person who pressed Send knows.
- **Must wake only the agent that was waiting when Send to agent was pressed**, so one that takes over waits for the next press. Copying never wakes one.
- **Must exit differently for a timeout and for a signal**, so that something asking again after a timeout can still be stopped (rationale).

## A new batch

**There's no stacking: the UI shows one batch, and a person chooses when to move to the newest in this session** (rationale).

- **Must remember as this session's newest whichever batch `selfie render` or `selfie review` with no batch names last**, and not one someone only looked at.
- **Must say when the batch being looked at isn't the session's newest, and offer to go there, to the same story if on one, and never switch by itself**, so an image can't change while someone is looking at it (rationale).
- **Must keep each story's diff as current against golden, or with no golden, against the image its newest note is on, and say so** (rationale). A batch's diff doesn't accumulate. That's only to look at: a decision is still on the story's new image.
- **Must offer one more layer on a story whose newest note is on an image other than its current and golden ones: When noted**, which is that image, with the boxes of the notes on it. With a golden, it has no hunks, since those are between the current image and the golden, so a note written there can't be on selected ones. With no golden, it's what the current image is compared with, so the hunks and the diff are between those two.
- Decisions need nothing here, since they're on image hashes (`docs/specs/renders.md` → Decisions).

## In the cloud

The cloud stores no notes yet (Scope: remote-notes), so a page there keeps them in the browser.

- **Must keep a project's notes in this browser's `localStorage`, shared by its tabs**, and say so when the browser refuses, since then nothing was kept.
- **Must only copy, and give text that names each render batch to `selfie pull`, with this origin as its remote, and each note's image by its hash**, since there's no `selfie notes` for an agent to run, and nobody waiting. An agent has the repository and the CLI, where a link to an image would need a browser signed in to a private repository (rationale).
- **Must let anyone reject, signed in or not**, since nothing leaves the browser until the person copies it themselves.

## Future

### Scope: remote-notes

Notes in the cloud service itself, keyed on the pull request and not a browser, so they follow the person and reach a waiting agent. A private repository's image links only work for someone with access.

Notes are instructions to an agent, so only someone with write access to the repository may send them, since anyone can view a public repository's renders.

### Batch history

Stepping through a session's earlier batches. They're reachable by URL.
