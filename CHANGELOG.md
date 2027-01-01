# Changelog

Every release of [`selfie.dev`](https://www.npmjs.com/package/selfie.dev) on npm, newest first, each tagged `vX.Y.Z` (`OPERATIONS.md` → Releasing). Up to 0.3.0, it was published as `@diffplug/selfie`.

The format is based on [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

### Changed

- Changes near each other that repeat across all the same stories are offered as one crosscut, where a button that pushed its toolbar along was two to accept.
- Clicking a square in the top bar's strip leaves it where it is, or slides the strip along when it's near an end, where the strip used to jump. Pointing at a square or the line names its story right away, a square shows when it's pressed, and the story on screen has a clearer outline.
- A story reads as approved as soon as Approve moves on from it, without waiting for the server, and as undecided again if that didn't go through.

### Fixed

- Approving or rejecting a story goes to the next undecided one, and from the end of the list around to any passed over, where it went to the next in the list even if that was already approved.

## [0.8.0] - 2026-12-31

### Changed

- The review page's top bar stays in view, and says what's being reviewed on every page of a batch: the pull request, with a link to it, or on your own machine the branch, and what its images are compared with. On a story it also has Approve, Reject, and every story that differs, each a square to click, or a line over all of them when there are too many. On the batch's page it has Approve all.

### Fixed

- A long story name no longer pushes its state out of the list beside a batch.

## [0.7.0] - 2026-12-29

### Changed

- `selfie skill quickstart` sets up commit statuses with no secret, and sends whoever administers a public repository to add it at `https://app.selfie.dev/new`.
- Stories render with Playwright 1.66.1 (Chromium 161), in its container image, where they used 1.63.0. That changes the default environment's ID, so every project's stories render again under the new ID, and some may look different.

## [0.6.0] - 2026-12-28

### Added

- `selfie push` in GitHub Actions needs no `SELFIE_TOKEN`: a job with `permissions: id-token: write` pushes with the token GitHub signs for it. It must be started by `push`, `workflow_dispatch`, `schedule`, `merge_group`, or `repository_dispatch`. With no `SELFIE_TOKEN`, any other job, such as a `pull_request` one, stops with `no-job-token` before it sends anything.

### Changed

- Changing the rendering environment, such as by taking a Selfie with a newer browser, compares each story with what was approved in the old one, where it used to list every story as added. Only what the change made look different needs approving. Environments are compared if they share a runner, operating system, and architecture, so `--native` renders are still never compared with a container's.

### Fixed

- A note written on the golden side of a changed story's live view is listed in the window it was written in.
- `selfie ui` serves on `@hono/node-server` 2.2.0, which has the security fixes of its 2.1.13 release.
- `selfie skill quickstart` says to use `npx --force selfie.dev` where `npx` stops with `EBADDEVENGINES`, an npm bug in projects whose `devEngines` names another package manager or Node.

## [0.5.0] - 2026-12-26

### Added

- `selfie skill quickstart` adds the Storybook addon as part of setting up a repository.
- `selfie.dev` is a Storybook addon too, for Storybook 8 and later. Add `addons: ["selfie.dev"]` to `.storybook/main.ts`, run `storybook dev` on Node 24.7.0 or later, and press Alt+Shift+R on any story, or click Note for agent, to write a note for your agent on it as it is. Copy all gives the agent every note, with a `selfie image` command for what you saw. It needs no render, and adds nothing to a built Storybook.
- A note can be written on a live story as it is, hovered, scrolled, or typed into: point at it and press `r`, or pick Reject as it is now under it. In Chrome and Edge, `selfie ui` keeps the browser's own capture of it, and Copy all gives the agent a `selfie image` command for that capture. In every browser, and in the cloud, the note also quotes what the story's page said: its story file, what's in the box, what's under the pointer and focused, and the last few clicks and keys.

### Fixed

- Selfie can write to its store on Windows, which refused every image with `EPERM`.

## [0.4.0] - 2026-12-24

### Added

- `selfie review --compact` groups exact repeated changes and keeps stories with extra changes in full.
- `selfie` and `selfie ui` run as a [Dor Tool](https://dor.tools): in Dormouse, the review page shows in the pane that ran the command, instead of in a browser. The README has the `dormouse.yml` entry.
- `selfie approve` and `unapprove` take `--review <reviewHash>` to check the comparison before deciding. By default `--all` checks the image pairs against the last local CLI review of that batch.

### Fixed

- Container renders retry transient Docker image pull failures once within the original 15-minute limit. On GitHub Actions a stalled first attempt gets three minutes.
- `selfie render` and `selfie review` now stop on stale output after a source change and on builds that change during rendering. Use `--build` to rebuild or `--no-build` to confirm current output.
- `selfie ui` serves on `@hono/node-server` 2.1.11, up from 2.1.5, which clears two advisories `pnpm audit` reports against it: a backslash in a request path read as a path separator, and an unhandled `ECONNRESET` during a WebSocket upgrade crashing the process.
- The local Storybook server never follows a symlink in a built Storybook, and `selfie.config.json` refuses an `initScript` or `storybookDir` reached through one, so a checkout can't make the server read a file outside its build.
- The cloud Worker accepts only the complete configured origins, scheme included, so an `http` request to an `https` origin's hostname is refused rather than routed. The migration toolchain uses patched dependency versions for its published glob advisories.

### Changed

- Selfie is published on npm as [`selfie.dev`](https://www.npmjs.com/package/selfie.dev), no longer as `@diffplug/selfie`, so run it with `npx selfie.dev <command>`, which also runs a project's own installed copy. Every command Selfie prints, shows, or copies for an agent now starts with `npx selfie.dev`. Its command is still `selfie`, but `npx selfie` runs an unrelated package.
- Copy all now gives the agent a `selfie image <hash>` command for each note with an image, including unchanged stories and earlier references. `--box` also exports the selected area and `--remote` can fetch a missing image.

## [0.3.0] - 2026-12-06

### Added

- While a render runs, its banner in `selfie ui` has a bar that fills as stories finish.
- The Selfie GitHub action gives how many stories failed as its `failed-count` output, and the quickstart skill's workflow names its job `storybook`, so a check list can tell it apart from the `selfie` commit status.

### Changed

- **Breaking:** `selfie push` and `selfie pull` reach an https remote only over TLS 1.3. A server or a proxy that speaks only TLS 1.2 could otherwise take the token under RSA key transport or finite-field Diffie-Hellman, which the post-quantum key exchange doesn't govern. They fail against one with `remote-not-post-quantum`.
- **Breaking:** `selfie push` and `selfie pull` follow no redirect, and fail with `remote-moved`, naming where it points, or, for a redirect on the remote's own server, the path asked for and the one it's sent on to. Through `https://hackathon.selfie.dev`, fetch dropped the token on the way to `app.selfie.dev`, so a push was refused as `not-allowed`, as if its token were wrong.
- **Breaking:** a `--remote` or `SELFIE_REMOTE` with a user, password, query, or fragment is refused with `bad-remote`, which names the bare address to use. A remote is its origin and path, under which every request goes, and plain http is allowed for any address on this machine, `[::1]` and all of `127.0.0.0/8` included, not only `localhost` and `127.0.0.1`.
- **Breaking:** an `environment` in `selfie.config.json` that can't be rendered as written is refused with `bad-config`, naming the key: an unknown key at any depth, such as `"viewport": { "widht": 400 }`, which rendered the default environment; a platform with a variant, such as `linux/arm64/v8`; a time zone Intl won't take, such as `Berlin`, or a locale not spelled as Intl spells it, such as `de_DE`; and an image, platform, native runner field, or browser flag that isn't a string, such as `"platform": ["linux/arm64"]`, which gave the environment a different ID. A locale or time zone the browser refuses though Intl takes it stops the render with one error, where every story failed.
- **Breaking:** `selfie.config.json` refuses a `storyTimeoutMs` of 0, and a `storyTimeoutMs` or `settleMs` past Node's timer limit of 2^31−1 ms, with `bad-config` before any build. A long timeout no longer ends a render a few milliseconds in with "worker passed its …ms run timeout", as stories that added up past that limit did.
- **Breaking:** a render closes every WebSocket a story opens before it connects, and reports it as a `request` error, which keeps the story's render from being reused, as a request leaving the Storybook does. A story that opens one renders as it does with no connection until the project stubs it, as the `fix-flakes` skill says. A story that asks for a file in other capitals, such as `/Logo.svg` for `logo.svg`, or through a symlink, gets a 404 on every machine, where a Mac's filesystem served it and Linux didn't.
- The first `selfie review` after upgrading renders again rather than reusing a batch, since the renderer changed.
- With `selfie ui`, every page on your machine keeps its notes, accepted crosscuts, and whether the shelf is open in one store for you, the SQLite database `~/.config/selfie/local-storage.db`, as the cloud's pages keep them in your browser, under the same keys: notes for each branch of each repository. It holds at most 5 MiB, as a browser does, and a change past that isn't kept, and says so. Each worktree's file from before moves into it the next time `selfie` or `selfie ui` starts there, its notes joined with any the store has for its branch. A value the store already holds otherwise stays, and the old file keeps the one it had, which stderr names. Servers writing at once, such as yours and an agent's, take turns by SQLite's lock, which a server that dies releases, so neither loses a note the other wrote at the same moment, as two on one worktree could.
- In the cloud, a page keeps notes for each pull request, by its branch, so notes written on one never show on another's shelf or reach its agent.
- In the cloud, each repository uploads with a token of its own, which uploads to its project alone, and the quickstart skill sets a repository's secret from `~/.config/selfie-cloud/upload-tokens/<owner>-<name>`.
- A note stays pending until a batch shows its story with another image than the story had when the note was written, whichever image the note is on, and a batch where the story is gone or failed with nothing rendered leaves it pending. A note written on the golden used to close on the next render even when nothing changed. A rejected story reads as Rejected on every story's pages too, not only a batch's.
- On a story's page under every story, the image stays on the render it opened on when a newer one arrives, and the page says "This isn't what's newest for this story" with "Go to the newest". It used to switch by itself, losing a note half written, a box being drawn, or the hunks picked out.
- `selfie review` refuses a bad `--baseline` or `hunkMergeDistance` before it builds or renders, and `selfie` and `selfie ui` refuse to start on a bad `hunkMergeDistance`. A well-formed batch ID that names no batch in the local store is `unknown-baseline`, where it was `no-baseline-batch` after the render.
- A `selfie.config.json` that exists but can't be read, such as for its permissions, is refused with `bad-config`, saying why, where it was reported as `no-config`.
- In a repository with no default branch Git can name, such as one made with `git init -b trunk` and no remote, a review counts only approvals at commits its batch reaches. It used to count approvals from a deleted branch of the same name, or from commits a reset dropped.
- `selfie flakes` reports a story whose play function throws in every render, with `play` in its `kinds`, and exits 1, since `selfie review` blocks on it. It used to say nothing, as if the story passed. A play error in only some renders is still `errors`.
- `selfie flakes` reports a story whose renders differ only by something that moved or by blank space, as `selfie review` shows it changed, and ranks stories by changed, moved, and spacing pixels together. It fails with `no-stories` and exit 2 when `--story` matches no story, or there are none, as `selfie render` does. Each run renders into a directory of its own, `<project>/flakes/<uuid>/`, kept for a day, so two runs for one repository can't spoil each other's report.
- A story whose play function throws says `failed` in the render's progress, as `selfie review` counts it, rather than `ok`, and the manifest's `totals.failed` counts it too. Error messages are stored without terminal color codes, which the review page showed as text.
- `selfie push` and `selfie pull` try again when an answer stops partway, as for a server they can't reach, and say why they couldn't reach it, such as `ENOTFOUND`, not only "fetch failed". A refusal from something in front of the remote, such as a gateway's 403, is reported by its status, where it was a `TypeError`.
- `selfie push` and `selfie pull` wait as long as a 429 or 503's `Retry-After` asks before trying again, up to 30 s, and fail at once when it asks for longer, saying how long. They used to try again after 1 s and 4 s regardless, and fail inside the wait.
- The `fix-flakes` and `quickstart` skills look for freezes a Storybook already has for Argos, Chromatic, Percy, or Loki, which a Selfie render doesn't turn on, and say how to reach them, often with an `initScript` and no change to the project. `fix-flakes` also says to stub a WebSocket, and how to keep something centered by `translateX(-50%)` on whole pixels.
- The cloud's sign-in page has the review page's look, with night colors for a system that asks for dark.
- On the review page, a button dips when pressed, hovers are for a mouse only, a dialog opens from nearly its own size, "Reading this batch…" shows only after 200 ms, a note flies to the shelf in 300 ms, and "Paste it to your agent" stays readable until it fades in its last 300 ms.

### Fixed

- Selfie runs with Git older than 2.31, such as on Debian 11 or Ubuntu 20.04. Every command that opens a project failed with `ENOENT: no such file or directory, realpath '--path-format=absolute'`.
- `selfie push` of a batch whose built Storybook holds a file bigger than the remote takes goes on without the built Storybook, and says `storybook: false`. Every push of that batch failed with `file-too-large` before any image went, so its commit never got a status.
- A `selfie push` that overlaps another push of the same batch, such as a retried CI step, finishes, instead of failing with `batch-finished` before it sent its decisions and status.
- In the cloud, a push of a built Storybook with more than about 1,000 files, or of a batch with more than about 1,000 changed pairs, succeeds. The cloud asked blob storage about each file and each pair in one request, past what a Worker may make, so such a push failed every time. A table says which files are here, and `selfie push` asks for the records the cloud wants a page at a time.
- In the cloud, a commit's status, its pull request's row, and the project page come from its newest batch of every story, so a `--story` batch pushed after CI's can't turn a failing commit green. After the GitHub App is reinstalled, the cloud gets a new token at once, where pushes failed with a 500 for up to 50 minutes.
- In the cloud, a project is found in any capitals, so a push to one GitHub spells `DiffPlug/Selfie` works, and a page under another spelling, escapes included, redirects to the one it's listed under. A commit's status ends on what the commit reads as when approvals and undos come quickly, and a visitor who leaves while the project's pull requests load no longer stalls the page for everyone else.
- In the cloud, a sign-out that fails says so rather than looking done, someone signed in to GitHub who isn't the writer reaches the mailing list in Chrome, a `next` holding a tab or newline can't send the writer off the site, and a batch's page still shows when the sign-in database is down.
- A render's file reached through a symlinked directory, which a worker could write to point at a file on the host, is refused, so `selfie review` and `selfie flakes` never read it, and `selfie push` never sends it.
- Two `selfie` commands opening a new project's store at once, such as two agents in worktrees of one repository, both start, where one could die with `database is locked`.
- The first Ctrl-C or SIGTERM stops every command, and one still running 10 s later is ended. `selfie push`, `pull`, `approve`, `diff`, and `review <batch>` ignored it, so `timeout 300 selfie push` didn't return. Stopping `selfie ui` stops the render its page started, and waits for that and every request still being answered before closing the store, which failed them with `database is not open`.
- The newest batch is the one that started last, and of two that started together the one with the greater ID, so a clone and the cloud agree. It was the one that arrived last, so a pull of an older batch made `selfie ui` offer it as the newest. A base is only a batch of every story from a clean tree, so a `--story` or uncommitted batch on `main` can't make stories read as added or unchanged, and `selfie pull` refuses any other base a remote sends.
- "Changed since main" leaves out stories a `--story` filter skipped, where it listed them as removed, and an approved removal reads as approved there and in `selfie review --baseline <batch>`, where it was a `removed` blocker.
- `selfie review --baseline '^HEAD'` and `selfie diff` exit 2 with `unknown-baseline`, and `selfie pull` no longer sends a negated ref to the remote. It was taken as a commit, and every story read as added.
- `dirtyPaths` in the JSON of `selfie review` and `selfie render`, and the review page's list of uncommitted files, hold real paths: a rename as both its paths, and a name with a space or an accent without Git's quotes and escapes.
- A story keeps up to 20 errors of each source in the manifest, not 20 in all, so a page logging 20 console errors can't hide its play failure from `selfie review`, or its reason for failing. A render job past 64 KiB keeps a non-ASCII story ID or init script whole, where it could be garbled and the story reported as never rendered.
- A story ID too long for a file name, such as about 28 CJK characters, renders, and two IDs that differ only by case no longer write one file on a Mac. A batch whose built Storybook couldn't be kept, such as on a full disk, says "This batch's Storybook wasn't kept" and why, where its "open this story" links stopped working silently.
- Aborting a render while Docker pulls the pinned image stops at once, where it ran the pull to its end, and aborting a `--native` render stops at once and leaves no browser profile behind. One failed browser relaunch fails only the story waiting on it, not every story after it.
- A story that times out while its browser context opens stops rendering, and keeps its timeout error. On macOS, a worker's last line is no longer lost, which made `selfie review` say "The worker stopped early" after every story rendered.
- On the review page, a note or decision the server kept though its answer was lost reads as kept and is listed once, where a note could show twice and reach the agent twice. A note that couldn't be kept stays on the page and the shelf says so, open or not. A local page whose first read failed no longer reports notes as kept that it never sent.
- Side by side, a note is on the story's own image, where it could land on the golden and reject nothing. A story with no image, such as a new story that fails, takes a note, and a removed story reads as Rejected once a note is on its golden, so Approve all leaves it alone.
- Selecting hunks no longer blanks a story's page when its hunks change. The rejection window opens once each time it's asked for, never by itself on the next story or on coming back. `f` flips between the images shown, and `?` lists only keys that do something on that story.
- In `selfie ui` and the cloud, the story list keeps its order and folders however it's narrowed, so next and previous follow it through a renamed story, and its search matches the same stories as Differences, by ID, title, and name. Folding a folder during a search folds it, and clearing a search leaves folders as they were before it.
- A crosscut keeps its near fits when a story's record arrives late, stays offered when its approvals are refused, and what's left after accepting half of a move reads as it really is, not as "Moved and spacing only".
- A read cut off partway is tried again rather than failing for good, and a batch's history that couldn't be read is tried again when the window regains focus, and says it didn't load, where it read "Reading these stories…" forever. Every story's pages say "This may be out of date" when the server is gone, and a failure always says something.
- An answer that comes after someone has moved on, from the first render or an approval, leaves them where they went, and `a` while the last decision is still on its way says it wasn't approved.
- A second finger doesn't take over dragging the rejection window, or a box being drawn.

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
