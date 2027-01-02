# Feedback: why

## Where notes are kept

**Why the branch, for a pull request.** A note is for the agent working on what it's about, and in the cloud that's a pull request's. Kept for the whole repository, notes on one pull request showed on every other's shelf wherever their stories hadn't changed since, and Copy all there gave them to the wrong agent. The cloud already finds a batch's pull request by its branch (`docs/specs/cloud.md`), and a page has its batch's branch without asking GitHub, so notes don't vanish when GitHub doesn't answer, or once the pull request is merged. A branch reused for a later pull request shares its notes, which the newer batches mostly show to be acted on.

## Notes

**Why any story.** The first thing a person wants to say to an agent while dogfooding Selfie's own UI is "this looks wrong", usually on a story that didn't change, or that's added because nothing has a golden yet. Notes only on changes would miss most of it.

**Why a note with no box is on the story's own image.** Which image is up while flipping changes with wherever the pointer leaves, as on its way to Reject, so a note taken from it could land on a golden nobody meant. Such a note rejects nothing, since a story reads as rejected only by a note on its very image, and a box drawn on a stacked image no longer shows once side by side, so it isn't taken either.

**Why notes don't decide anything.** A decision is a claim about whether an image is right, and a note is a request. Keeping them apart means what blocks has nothing new to reason about, and a person can write "make this bigger" on an image they'd still approve.

**Why nothing records a note being handed over.** Notes used to be drafts until sent, with an agent's replies and a person's answers after, and resolved by the person. Each state was something for the person to keep track of, when what they want to know is whether the image is right yet. A new image answers that, so a note is pending until one replaces the image its story had, and handing notes over twice costs nothing but reading them again.

**Why only a new image closes a note.** It's the same reason moved stories need a decision: the agent is the one claiming it's fixed, so it can't also be the one saying so. A new image is the change itself, and a person who still sees what's wrong writes another note. A story that's gone, or that failed with nothing rendered, is no image at all, so a change that broke the story doesn't read as having answered what was said about it.

**Why a note records whether its story was gone.** A story that's gone and one that failed with nothing rendered both show their golden, so Reject on either writes the same note on it. Without `removed`, a note like "this crashes, fix it or drop it" on a failed story would reject the removal it asked for, keeping it out of Approve all.

**Why a note holds the story's image as well as its own.** A note may be on the golden, or on the image an earlier note is on, which the story's own image already differs from. Judged by the image it's on, such a note would close on the first render after it, whether or not anything changed, and stay pending when an agent put the golden back.

## Live notes

**Why the browser's own capture.** A script that draws a page into an image leaves out pictures from other sites and some CSS, so it can show an agent what the person never saw, and the agent would act on that. The browser's own capture is the pixels on screen, at the cost of a prompt once a page, in Chrome and Edge. Where it can't capture, what the page says still tells an agent which element, and in what state.

**Why on the image beside it.** A note of its own kind would need its own rules for rejecting and for being acted on. On the image beside it, a live note rejects that story, and is pending until a new image replaces that one, as any note does. Its box is all of that image, since what was drawn is on the live story, which needn't line up with the render.

**Why nothing shows over it until it's captured.** A hover is the commonest reason to note a live story rather than its image, and a layer under the pointer ends it.

**Why what the page says is cut short and quoted.** The script runs beside the story's code, which is whatever branch was built, and an agent is given what it says. One line a fact, cut short, and quoted as the page's own, it can't pass for what the person wrote.

## The shelf

**Why only copying.** There used to be Send to agent as well, to an agent blocked in `selfie agent-await-feedback`, and `selfie notes`, which printed each note with a picture of it. Pasting does the same for any agent, with nothing left running and nothing kept in the store to say who's waiting. A review shows differences and failures. A note can also be on an unchanged story, or on a reference that has since changed. Looking up the image by hash makes both available without keeping a copy per note.

**No paths in Copy all.** The cloud's page knows no one's paths, and a path from one machine is wrong in another worktree or for an agent elsewhere, while a batch and a hash name the same image everywhere.

## A new batch

**Comparing with a note, with no golden.** The loop this exists for often starts on a story with no golden: someone looks at a live story, notes what's wrong, and an agent changes it. Without this, both images would read as added, with nothing to compare, which is the one moment a person most wants a diff.

**Why no stacking.** Stepping through diffs from run to run raises what each is against, and how to show it, before anyone has needed it. One batch, one diff, and one image per note answers "did this get fixed?" with a single flip. Earlier batches are still reachable by URL.

**Why a banner, and not switching.** A person reading an image shouldn't have it change under them because an agent finished. Whether someone actively waiting would rather it switched is an open question for using it.

**Why a note on an image that didn't change stays pending.** An agent can sincerely believe it fixed something, when its change didn't reach the story. Its note still being on the shelf says so.

## In the cloud

**Hashes, not links.** An agent acting on a rejection has the repository and `selfie`, and a link to an image works only in a browser signed in to a private repository, which an agent's fetch isn't. A pull can leave out an older reference once newer approvals have replaced it. The image command can still request that one image through the same project and access check.
