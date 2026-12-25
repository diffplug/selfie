# Feedback

> How a person tells a coding agent what they see, on the images themselves: by rejecting them, with notes.
>
> - Owns notes, rejecting, and the shelf. `docs/specs/ui.md` owns the routes, the screens they sit on, and where a page keeps things, and `docs/specs/access.md` who may reach them.

Source of truth: `ui/src/client/RejectionWindow.tsx`, `ui/src/client/Feedback.tsx`, `ui/src/client/keptNotes.ts`, and `ui/src/shared/notes.ts`; tests in `ui/test/filter.test.ts` and `ui/test/kept.test.ts`, and stories in `Parts/Rejection window`, `Parts/Shelf`, `Pages/Batch`, `Pages/Story/States`, and `Pages/Story/Notes`.

## Where notes are kept

- **Must keep notes as a page keeps anything** (`docs/specs/ui.md` → Kept).
- **Must keep a page's notes for one pull request, which is its batch's branch, or with none, its commit, under its project's scope** (`docs/specs/ui.md` → Kept), and a page of every story its checkout's, which in the cloud is the default branch (`notesKey`, rationale).
- **Never keep a note in the store**, since nothing but the page reads one. Reserved: **Scope: remote-notes**.

## Notes

A note is what's wrong with an image, for an agent to act on.

| Note | Is |
|---|---|
| `id` | A number among the notes kept with it, short enough to say |
| `story` | The story's name, so a note follows it into later batches |
| `batchId` | The batch it was written on |
| `imageHash` | The image it's about, or null for a story with no image, such as one that failed |
| `renderedHash` | The story's image on that batch, which may not be the one it's about, or null if it had none |
| `removed` | Whether the story was gone from that batch, so a note on its golden there is on its removal (rationale). False on a note kept before notes held it |
| `box` | The part of that image, in its pixels, or null for all of it |
| `text` | What's wrong |
| `at` | When it was written |

- **Must let a note be on any story with any state**, not only on one that changed, since most feedback is that something looks wrong (rationale).
- **Must put a note on the image showing: stacked, the one shown, where the diff image counts as the current one, and side by side, where every image shows, the story's own image, or with none, its golden** (rationale). A story with no image to show takes a note too, with no image.
- **Must take a note's box from what someone drew on a stacked image, or a zoomed one where it's the story's only image, or else the box around the hunks they selected, or else all of the image**, on the image the note is on.
- **Must draw a note's box on the image it's about, and on no other**, since a box is only meaningful on the pixels it was drawn on. A note on all of the image is a frame around it.
- **Must name a note the same wherever it's shown, as Note and its `id`, on its chip on the image and in every list, and show both while either is pointed at**, so each note in a list can be found on its image.
- **Must never let a note approve, undo an approval, or block anything.** What blocks doesn't know notes exist (rationale).
- **Must keep no record of whether a note's been handed over**, so copying it again loses nothing (rationale).
- **Must count a note as pending until a batch rendered after it was written shows its story with another image than the one it had then** (`isActedOn`, `renderedHash`), whichever image the note is on, and not one that rendered the same image, or has no image of the story: one that didn't render it, that it's gone from, or where it failed with nothing rendered. Nothing else closes a note, so an agent's change that moved nothing leaves it pending (rationale). A page goes by the batch it shows, or on every story, each story's newest render.
- **May delete any note.**
- **Must find a note to delete by when it was written, its story, and what it says, never by its `id` alone, and keep a note's `id` when a change that wasn't kept is made again (`docs/specs/ui.md` → Kept), unless another note has it by then, and never add a note that's already there by those three**, since another tab may have given the same `id` to a note of its own.

## Rejecting

Reject, or `r`, on a story's page opens the rejection window: notes on the image showing, one at a time.

- **Must open the window along the top of the page, clear of the images, and let it be dragged anywhere by its title**, which stays on screen.
- **Must list the notes already on the story's image in the window**, so a second isn't written by mistake.
- **Must save a note and empty the box for another with Save note and add another, or ⌘↵**, and show it going to the shelf.
- **Must offer one way out, greyed out while anything's written, so nothing written is lost: Cancel, or Esc, with no note on the story's image, which rejects nothing, or once there is one, Go to next change, or ⇧⌘↵**, which goes on to the next story if this one takes a decision, as approving does, and otherwise closes.
- **Must open the window when a box is drawn**, and keep the box for the next note saved.
- **Must open the window once for each time someone asks**, by Reject, `r`, a drawn box, or rejecting a story with no render, and never by itself: not on another story, not while a story is found, not on coming back to a story it was left open on, and not on a new render of the same one, or on going to it from every story's offer of the newest.
- **Must read a story as rejected while a note is on its very image, and that image isn't approved**, on every page of a batch and of every story: the Rejected label and filter, and out of Needs a decision and the way to the undecided. Approving the image ends it, and so does a new image, which the note isn't on.
- **Must take the very image of a story with no image here, removed or failed with nothing rendered, to be its golden, for a note written while the story had no image and was removed just as it is here** (`isOnImageOf`, `removed`), since the golden is what its page shows and what Reject writes a note on. A note written while the story failed never rejects its removal, nor one written on its removal a failure, and a note on no image, such as one on a story that failed with nothing rendered and had no golden, never rejects a removal.
- **Never store a rejection as a decision**, so it never turns a commit red, blocks a review, or reaches another store (`docs/specs/renders.rationale.md` → A rejection isn't a decision).

## Starting from a Storybook

`selfie` alone (`docs/specs/cli.md` → selfie alone) opens at every story (`docs/specs/ui.md` → Screens). An agent's part is what the person pastes, then its change, then `selfie render --story <story> --build`.

## The shelf

Every pending note, as a toast at the bottom right of every screen, titled "Notes to send to agent" with their count.

- **Must show nothing of the shelf until there's at least one pending note, or a change to the notes that couldn't be kept**, so someone not using an agent never sees any of this.
- **Must open to list the pending notes under their stories, each linked, with the story on screen marked, and each note with what it says and a way to delete it**, which the page keeps open or not (`docs/specs/ui.md` → Kept). Choosing a note goes to its story and shows its box.
- **Must say on the shelf, open or not, when a change to the notes couldn't be kept, and why, until the page has no change of them the server hasn't kept**, since the note saved or deleted is then only on this page (`docs/specs/ui.md` → Kept).
- **Must offer one button to hand them over, Copy all**, which gives text with every pending note, under the render batch each was written on, naming each note's image by its hash and its box by its pixels.
- **Must copy straight to the clipboard, saying so on the button, and show the text only if the browser refuses**, so copying is one click.
- **Must copy exactly the notes the shelf lists**, so what someone sees is what their agent gets, whichever batch the page goes by.
- **Never name a filesystem path in that text.** Name the folder and give `selfie review <batch>` for each batch's differences and failures (rationale).
- **Must give an `npx selfie.dev image` command for each note with an image**, using `imageHash` even when the rendered image differs, with `--box` for a nonempty selection. See `docs/specs/cli.md` → Image. Local text points to `npx selfie.dev render --build` in a trusted checkout afterwards.

## A new batch

**There's no stacking: the UI shows one batch, and a person chooses when to move to the folder's newest** (rationale).

- **Must take as the folder's newest batch the newest finished batch recorded on its branch, or with no branch, at its commit**, which is what an agent's `selfie render` there records, and never one someone only looked at.
- **Must say when the batch being looked at isn't the folder's newest, and offer to go there, to the same story if on one, and never switch by itself**, so an image can't change while someone is looking at it (rationale). A story's page on every story does the same with that story's newest render (`docs/specs/ui.md` → Screens).
- **Must keep each story's diff as current against golden, or with no golden, against the image its newest note is on, and say so** (rationale). A batch's diff doesn't accumulate. That's only to look at: a decision is still on the story's new image.
- **Must offer one more layer on a story whose newest note is on an image other than its current and golden ones: When noted**, which is that image, with the boxes of the notes on it. With a golden, it has no hunks, since those are between the current image and the golden, so a note written there can't be on selected ones. With no golden, it's what the current image is compared with, so the hunks and the diff are between those two.
- Decisions need nothing here, since they're on image hashes (`docs/specs/renders.md` → Decisions).

## In the cloud

The cloud stores no notes yet (Scope: remote-notes), so a page there keeps them in the browser.

- **Must give text that tells the agent to `selfie pull` each render batch, with this origin as its remote, before it reviews it**, since the batch isn't in the agent's store yet. An agent has the repository and the CLI, where a link to an image would need a browser signed in to a private repository (rationale).
- **Must include the page's origin as `--remote` on the image command** (`docs/specs/sync.md` → Pushing and pulling).
- **Must let anyone reject, signed in or not**, since nothing leaves the browser until the person copies it themselves.

## Future

### Scope: remote-notes

Notes in the cloud service itself, keyed on the pull request and not a browser, so they follow the person. A private repository's image links only work for someone with access.

Notes are instructions to an agent, so only someone with write access to the repository may send them, since anyone can view a public repository's renders.

### Batch history

Stepping through a folder's earlier batches. They're reachable by URL.
