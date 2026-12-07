# Changelog

Every release of [`@diffplug/selfie`](https://www.npmjs.com/package/@diffplug/selfie) on npm, newest first, each tagged `vX.Y.Z` (`OPERATIONS.md` → Releasing).

The format is based on [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

## [0.3.0] - 2026-12-06

### Changed

- The `fix-flakes` and `quickstart` skills look for freezes a Storybook already has for Argos, Chromatic, Percy, or Loki, which a Selfie render doesn't turn on, and say how to reach them, often with an `initScript` and no change to the project.
- In the cloud, a page keeps notes for each pull request, by its branch, so notes written on one never show on another's shelf or reach its agent.
- With `selfie ui`, every page on your machine keeps its notes, accepted crosscuts, and whether the shelf is open in one store for you, the SQLite database `~/.config/selfie/local-storage.db`, as the cloud's pages keep them in your browser, under the same keys: notes for each branch of each repository. It holds at most 5 MiB, as a browser does, and a change past that isn't kept, and says so. Each worktree's file from before moves into it the next time `selfie` or `selfie ui` starts there, its notes joined with any the store has for its branch. A value the store already holds otherwise stays, and the old file keeps the one it had, which stderr names. Servers writing at once take turns by SQLite's lock, which a server that dies releases.
- In the cloud, each repository uploads with a token of its own, which uploads to its project alone, and the quickstart skill sets a repository's secret from `~/.config/selfie-cloud/upload-tokens/<owner>-<name>`.
- `selfie flakes` reports a story whose play function throws in every render, with `play` in its `kinds`, and exits 1, since `selfie review` blocks on it. It used to say nothing, as if the story passed. A play error in only some renders is still `errors`.
- `selfie flakes` reports a story whose renders differ only by something that moved or by blank space, as `selfie review` shows it changed, and ranks stories by changed, moved, and spacing pixels together. It fails with `no-stories` and exit 2 when `--story` matches no story, or there are none, as `selfie render` does. Each run renders into a directory of its own, `<project>/flakes/<uuid>/`, kept for a day, so two runs for one repository can't spoil each other's report.
- `selfie push` and `selfie pull` reach an https remote only over TLS 1.3. A server or a proxy that speaks only TLS 1.2 could otherwise take the token under RSA key transport or finite-field Diffie-Hellman, which the post-quantum key exchange doesn't govern. They fail against one with `remote-not-post-quantum`.
- `selfie push` and `selfie pull` follow no redirect, and fail with `remote-moved`, naming where it points. Through `https://hackathon.selfie.dev`, fetch dropped the token on the way to `app.selfie.dev`, so a push was refused as `not-allowed`, as if its token were wrong.
- `selfie push` and `selfie pull` try again when an answer stops partway, as for a server they can't reach, and say why they couldn't reach it, such as `ENOTFOUND`, not only "fetch failed". A refusal from something in front of the remote, such as a gateway's 403, is reported by its status, where it was a `TypeError`.
- A story whose play function throws says `failed` in the render's progress, as `selfie review` counts it, rather than `ok`, and the manifest's `totals.failed` counts it too. Error messages are stored without terminal color codes, which the review page showed as text.

### Fixed

- An environment in `selfie.config.json` whose image, platform, native runner field, or browser flag isn't a string is refused with `bad-config`. A list holding one string, such as `"platform": ["linux/arm64"]`, was taken as that string but gave the environment a different ID, and a browser flag that was a list stopped the command with a `TypeError`.
- In the cloud, a push of a built Storybook with more than about 1,000 files, or of a batch with more than about 1,000 changed pairs, succeeds. The cloud asked blob storage about each file and each pair in one request, past what a Worker may make, so such a push failed every time. A table says which files are here, and `selfie push` asks for the records the cloud wants a page at a time.
- Two runs of `selfie ui` on one worktree, such as yours and an agent's, keep both of two notes written at once. One server's note was lost, though its page said it was kept.
- In `selfie ui` and the cloud, folding a folder in the story list during a search folds it, and clearing the search leaves it as it was before. It used to stay open, and then closed once the search was cleared.

## [0.2.0] - 2026-12-05

### Added

- `selfie pull <batch>` takes a batch the remote holds, such as one CI rendered, with its images, and then pulls its commit, so `selfie review <batch>` shows what CI saw. Notes copied from the cloud name their batch for this.
- `selfie diff <batch> <story>` paints what changed in one story, highlighted on its current image, writes it as a PNG beside the images `selfie review` exports, and prints its path and pixel diff. `--baseline` compares as `selfie review --baseline` does ([#118](https://github.com/diffplug/selfie/pull/118)).

### Changed

- **Breaking:** rejecting isn't a decision any more. Reject, or `r`, on a story's page opens a window along the top for notes on what's wrong, for your agent: save each with ⌘↵, then go to the next change with ⇧⌘↵, or cancel with Esc. Notes wait in "Notes to send to agent" at the bottom right of every screen, where Copy all copies them for any agent. The page keeps them, as it keeps which crosscuts are accepted: in the cloud, in your browser, and with `selfie ui`, in a file for the folder beside the store, so they outlast restarting it. A rejected story reads as Rejected, has its own filter, and is never approved in bulk or by a crosscut. `r` replaces `m`. `selfie reject` is gone, and so is the `rejected` blocker: a commit's status is red only when a story fails. `summarizeBatch` has no `unapproved`, which is now the same as `undecided`.
- **Breaking:** notes have no states. A note is pending until a batch rendered after it shows its story with another image, so nothing is a draft, sent, replied to, or resolved. `selfie reply`, `selfie notes`, and `selfie agent-await-feedback` are gone, and notes are no longer in `store.db`: what's copied names each note's image by its hash, which `selfie review <batch>` gives as a file.
- **Breaking:** to undo an approval, `selfie unapprove <batch>`, or Undo approval on the story's page: the image reads as undecided, and its decision says `undone` and who undid it. The store's schema is version 2, with `decisions.undone`, so every store, local and in the cloud, must be reset ([OPERATIONS.md](OPERATIONS.md#resetting-a-project-store)).
- **Breaking:** `selfie` needs Node 24.7.0 or later, not 24.0.0, for the post-quantum key exchange below.
- `selfie push` and `selfie pull` reach an https remote only under the post-quantum key exchange `X25519MLKEM768`, so a token never goes under X25519 alone. On a Node that can't do it they fail with `node-not-post-quantum`, and against a server or a proxy that won't, with `remote-not-post-quantum`.
- **Breaking for agents:** `selfie review` no longer paints a diff image for every changed story. Its document is `schemaVersion: 2`, and `differences[].diff` is gone. `current`, `golden`, `pixelDiff`, and `hunkGroups` are as they were. An agent that opened `diff` should run `selfie diff <batch> <story>` and open the `diff` path it prints, and `next` says so whenever anything changed.
- `selfie review` doesn't run the differ for a pair whose result it already keeps, so reviewing a batch again is faster: about half a second less for 80 changed stories.
- `selfie push` sends each changed pair's record, and no longer a diff image and pixel diff, which nothing read. `diffs` in its JSON counts the records it sent. Once `app.selfie.dev` no longer takes them, a `selfie push` from 0.1.0 fails at its last step, after everything else has gone, so upgrade ([#120](https://github.com/diffplug/selfie/pull/120)).

### Removed

- `selfie review` writes no `review.json` beside a batch's exported images, and the library no longer exports `readReviewCache` or `ReviewCache`. Its JSON already has each difference's paths and pixel diff, and the store has every fact about a batch ([#120](https://github.com/diffplug/selfie/pull/120)).

## [0.1.0] - 2026-11-28

### Added

- The first release on npm, as `@diffplug/selfie`, with one command, `selfie`, which runs on Node 24 or later ([#100](https://github.com/diffplug/selfie/pull/100)).
- `selfie render` and `selfie review` render a built Storybook in a container pinned by digest, and say what changed against what its Git history approved, as one JSON document whose exit code says whether anything blocks.
- `selfie approve` and `selfie reject` decide on a batch, and `selfie ui` serves a page to look and decide on.
- Notes: a person points at an image in `selfie ui`, and a coding agent gets them with `selfie agent-await-feedback`, and answers with `selfie reply`.
- `selfie push` and `selfie pull` share batches and decisions with `app.selfie.dev`, which gives each commit a `selfie` status on GitHub.
- `selfie flakes` finds stories that don't render the same way every time, and `selfie skill` prints guides for a coding agent: `quickstart` and `fix-flakes`.
