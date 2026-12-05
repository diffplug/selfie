# Feedback: why

## Sessions

**Why the worktree's top folder.** Each worktree is one agent working on one thing, and two of them sharing a store is the normal case here, so the session can't be the store. It isn't the exact working directory, so that running from `cli/` joins the same session, and that's also where `selfie.config.json` lives. Separate Selfie projects in subfolders of one repository would need more, and nobody has that yet.

## Notes

**Why any story.** The first thing a person wants to say to an agent while dogfooding Selfie's own UI is "this looks wrong", usually on a story that didn't change, or that's added because nothing has a golden yet. Notes only on changes would miss most of it.

**Why notes don't decide anything.** A decision is a claim about whether an image is right, and a note is a request. Keeping them apart means what blocks has nothing new to reason about, and a person can write "make this bigger" on an image they'd still approve.

**Why nothing records a note being handed over.** Notes used to be drafts until sent, with an agent's replies and a person's answers after, and resolved by the person. Each state was something for the person to keep track of, when what they want to know is whether the image is right yet. A new image answers that, so a note is pending until one replaces the image it's on, and handing notes over twice costs nothing but reading them again.

**Why only a new image closes a note.** It's the same reason moved stories need a decision: the agent is the one claiming it's fixed, so it can't also be the one saying so. A new image is the change itself, and a person who still sees what's wrong writes another note.

## Waiting for feedback

**Why a heartbeat in the store, and not a socket.** The command and the UI's server are separate processes, and either may start first or not at all. The store is what they already share, and a row that goes stale needs no cleanup when a process dies.

**Why a timeout and a signal each have an exit code.** Some agents can't leave a command running for hours, so they need to tell "nothing yet, ask again" from "something went wrong". A signal means someone wants it to stop, so a loop that asks again on a timeout mustn't ask again on that.

## A new batch

**Comparing with a note, with no golden.** The loop this exists for often starts on a story with no golden: someone looks at a live story, notes what's wrong, and an agent changes it. Without this, both images would read as added, with nothing to compare, which is the one moment a person most wants a diff.

**Why no stacking.** Stepping through diffs from run to run raises what each is against, and how to show it, before anyone has needed it. One batch, one diff, and one image per note answers "did this get fixed?" with a single flip. Earlier batches are still reachable by URL.

**Why a banner, and not switching.** A person reading an image shouldn't have it change under them because an agent finished. Whether someone actively waiting would rather it switched is an open question for using it.

**Why a note on an image that didn't change stays pending.** An agent can sincerely believe it fixed something, when its change didn't reach the story. Its note still being on the shelf says so.

## In the cloud

**Hashes, not links.** An agent acting on a rejection has the repository and `selfie`, and a link to an image works only in a browser signed in to a private repository, which an agent's fetch isn't. A batch and a hash name the image exactly, `selfie pull <batch>` brings it, and `selfie review <batch>` gives it as a file, beside the image it's compared with.
