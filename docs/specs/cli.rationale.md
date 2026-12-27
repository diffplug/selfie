# CLI — Rationale

> Informative companion to [cli.md](cli.md): the evidence behind its rules, keyed by that spec's headings. Nothing here is normative.

## Commands

**A play function that throws blocks.** It's a test that failed, and the image doesn't show the state the story was meant to reach, so a person looking at it is wasting their time. It used to be an advisory, which left the exit code alone, because Dormouse has two stories with real `play` errors and every review of it would have exited 1. Nobody working on Dormouse knew those errors existed, which is the argument against advisories: what stops nothing gets ignored, and could be approved into what later batches compare with. The image is kept, because it's how to work out why.

**Exit 2 and a typo.** A pattern that matches nothing at all is 2, while one typo beside a good pattern is 1: the second batch did render something, and would otherwise read as a pass.

**Everything is one document, including failures.** An agent that parses stdout shouldn't need a second path for the failure case. A build command's stdout could break that, so it goes to stderr. Timings are for people, so they went to stderr too.

**Two verbs rather than flags.** `--no-reuse` and `--stability` were flags on `review` because one verb did both jobs. Someone reviewing wants it as fast as possible, and someone recording wants a render, perhaps two a minute apart to look for flakiness, so each is a verb. The `--no-reuse` measurements here are what `selfie render` does now.

**A signal stops every command.** The binary handles SIGINT and SIGTERM itself so that a render can remove its container before the process ends, which turns off Node's default of ending at once. Most commands never look at the signal, such as a `push` or `pull` waiting on a server that doesn't answer, so the signal ends them after the grace, and `timeout 300 selfie push` returns. 10 seconds covers a render's own stop: its worker gets 5 seconds after SIGTERM before SIGKILL.

## Library

**Facts and verdicts apart.** The local review UI is the next caller. It approves images one at a time, and must show what's left after each without re-rendering, so whatever computes a verdict must take only what a comparison returns. `summarizeBatch` does, and the CLI's `blockers` and `undecided` both come from it, so they can't disagree.

**Coded errors.** A UI wanting to tell "no such batch" from "not a repository" would otherwise be reading message text.

## Local data

**A hash after the readable slug.** Slugifying is lossy: `a/b-c` and `a-b/c` read the same. Eight hex digits keep them apart, and since a slug always ends with them and never holds a dot, nothing can equal `d1.env`.

**One store across SSH and HTTPS.** Someone cloning a repository twice, once each way, is the same project with the same approvals. Dropping the port costs nothing real: two different repositories at one host and path, on two ports, is not worth a separate case.

## Review

**A dirty batch is recorded, not refused.** Rendering uncommitted work is the point of the loop. It can be compared and approved like any other.

**A diff image only when asked.** Every review painted, encoded, and wrote a PNG for every changed story, which no page read once a browser drew its own (`docs/specs/ui.md` → Screens), and an agent opens a few at most. So the document gives each difference's images, `pixelDiff`, and `hunkGroups`, and `selfie diff` paints the one an agent asks for (`docs/plans/diffs.md` → Decisions).

**Why a kept record skips the differ.** A reused batch with 80 changes spent 1,086 ms of its 1.36 s on diffs it had already computed, about 13 ms a story, and the differ ran then for the diff image's mask, which no record holds. Measured 2026-11-30 on a Mac busy with other work, on 80 of Selfie's own stories with one 60×20 block changed in each: a review of the batch again spent 1.0 to 1.6 s in its diff phase while it still painted, and 0.49 to 0.77 s without the differ, which is now all exporting the two images. One at a time, the differ took 160 ms for the 80 pairs, and painting and encoding the diff image another 510 ms.

**A gitignored built Storybook isn't dirty.** It usually is ignored, so counting it would make every review dirty. [Checking the build](cli.md#checking-the-build) handles stale output separately.

**`--baseline` exits 1 on any difference.** Blockers answer "what has nobody approved", and two batches that differ can have every image approved. Someone looking for flakiness is asking what differs.

**Hunks, by a recursive 9-slice.** Whole-page render made any change in a page's height a size change, and a size change once compared nothing: on Selfie's own stories, moving one row put 5 of 18 changed stories there with nothing highlighted. Matching from the edges fixed that, but a heading changed near the top and rows moved near the bottom were then one band, where shifted rows ghost. Trimming all four sides and recursing gives the heading its own 182×18 box, and separates changes side by side, which rows alone can't.

**Why a hash never decides a match.** The differ runs in plain TypeScript, so it hashes rows and blocks with a 32-bit MurmurHash3 instead of Node's SHA-1, and a 32-bit hash collides about once in 80,000 rows. Each hash only finds candidates, which are compared pixel for pixel, so a collision costs a comparison and the hunks and kinds stay those of the images. On 164 real pairs from Selfie's local stores, 1.6 megapixels on average, the old and new differs gave byte-identical diff images and `PixelDiff`s. Finding hunks and kinds went from a median of 5.0 ms to 4.1 ms a pair, and a mean of 25.2 ms to 22.9 ms, though painting used to be inside it and no longer is. With painting and PNG encoding, the median went from 8.5 ms to 9.8 ms, and the mean from 31.2 ms to 33.1 ms, on a machine busy with other work. Painting is a fade over every pixel and then a pass over the mask that skips four empty bytes at a time, about 0.7 ms more than the fade alone on 1.6 megapixels.

**Why the mask counts tints.** The mask is what the differ hands a painter, so a page can draw the highlight itself, and it had to reproduce the diff image byte for byte. A kind per pixel isn't quite enough: the tint is blended over what's beneath it, so a block that landed where another left is tinted twice, and a seam can cross a hunk painted before it. Two bits of color and a count of tints say exactly what was painted, in order.

**Why anchors must be unique.** The first prototype cut at the longest run of identical rows, and table rows matched the wrong table rows, pairing 27 rows of one image with 153 of the other. Requiring a row that appears once in each stopped that on Selfie's stories, and a story that had split into 11 hunks came out as 2.

**Moved and spacing.** Rows that line up only take a differ so far: a change in one column defeats them, so a list whose thumbnails changed height has its text shift beside them, and the shifted text ghosts, showing in pink twice over. On three real changes:

| Change | Stories | Changed pixels before | After | Only moves and spacing |
|---|---|---:|---:|---:|
| Selfie's own stories | 19 | 1,800,770 | 405,302 | 0 |
| Dormouse, a layout shift | 134 | 1,247,839 | 595,950 | 59 |
| Dormouse, a restyle | 290 | 337,008 | 328,104 | 0 |

It takes 4 to 10 ms an image on average, 17 ms at worst, and a story's stats come to 1 to 2 KB. Those are three changes in two projects, all at 1×.

**Why the account is checked.** Calling something moved can hide a change, so the claim isn't taken on trust. The current side is rebuilt from what was matched and compared with what's really there, and what the golden had that matched nothing counts too. Without that last part, deleting one block while moving another would read as nothing changed. Measured on the three changes above, it adds 175,318 changed pixels on Selfie's stories, 2,525 on the restyle, and 5,163 on the layout shift, and no story's label depends on it. It's the difference between a label that's usually right and one that can be relied on.

**Why a hunk must gain from it.** Rebuilding a hunk that was restyled counts its pixels on both sides, so taking moves everywhere made the restyle above 18% worse than comparing in place, in a prototype. Comparing whichever is better fixes that, and a hunk compared in place gives up its blocks, since its pixels are already judged where they are.

**Why matching crosses hunks.** Moving a button sideways leaves matching columns between where it was and where it is, so the 9-slice makes two hunks, and neither alone holds a move. The most obvious kind of move read as two changes until blocks could match across hunks.

**Why what spacing pushes along has stayed put.** A block's place is measured within its hunk, past any spacing. Measured in the image instead, everything below a gap that grew read as moved, and a page with a taller gap, a moved button, and a changed footer was blue from top to bottom, with the one thing that really moved lost in it.

**Why a block has a minimum size.** A single pixel identical to one elsewhere is a coincidence, and a row of little ones floods the document. Letting blocks of any size move gave 131 entries on the layout shift, against 75 at 9 pixels, for 593,522 changed pixels against 595,950, and the same 59 stories. 25 pixels was hardly different again, at 73 entries and 597,639, so 9 is what's small enough to keep a 3×3 bullet.

**Why spacing is tied to what's around it.** A solid row looks the same whether it's a gap that grew or a new banner. A band of the background, or of the color just outside it, can only read as a gap. A banner the color of what's around it, or one that grew, reads as spacing, which is what it looks like on the page too.

**Why moved stories still need a decision.** A layout shift can be the bug. The label says how little there is to look at, and the "Moved and spacing only" filter means a person can approve them all at once, but that's their decision to make. It also keeps what a batch's blockers and exit code say from depending on how a differ reads pixels.

**Why the merge distance only groups.** It first changed the hunks themselves, which meant it changed diff images, two caches keyed without it, and any approval keyed by a hunk's content. So hunks are now a pure result of two images, and grouping happens when something is shown, so a project can change its distance freely.

**Why the cut sizes don't follow the scale.** A 2x render cuts at half the CSS size, which only makes hunks finer, and grouping follows the scale. Scaling the cuts would make a diff depend on more than its two images.

**Why the distance leans small.** On a style tweak to dormouse changing 290 of 541 stories, groups by distance totaled 1,694 at 12 px, 1,061 at 48, 693 at 96, and 467 at 200, with the most in one story falling from 19 to 6. Selfie's own two-edit change gave 2 at every distance. Much of dormouse's count is the four corners of a rounded button, whose middle didn't change. Someone can select groups to join them, and nothing yet splits one, so too many is the error to prefer.

### What blocks

**An approved change doesn't.** This is what makes "commit, review again, no re-approval" exit 0, and it's the behavior `docs/specs/system.md` → Approvals asks for. The change stays in `differences`, with who approved it, so nothing is hidden.

## Output directories

**Pruning loses no facts.** Batch directories were first where a batch's dirty flag and baseline lived, so pruning one stopped it being acted on. Those moved to the store (`docs/specs/renders.rationale.md` → Render batches), and a batch directory can be deleted at any time.

**Per-batch directories rather than one reused one.** A reused directory would be smaller to describe, but a concurrent review, or an agent still reading the last review's images, would see files change underneath it. A batch ID in the path also means a batch's JSON keeps pointing at its own images.

**Twenty.** It is meant to outlast an agent's review, fix, review cycle within one task, and be small. Batch directories only hold what differs: the 541-story review with nothing changed left 48 KB, holding the images of the 2 stories with `play` errors, and one with 130 changed stories left 14 MB, or about 110 KB per changed story. Twenty batches each changing all 541 would hold about 1.2 GB. A render directory holds every story's PNG, so it can't outlive its review.

**The store still grows.** Blobs grow only with new images, but nothing deletes either them or a batch's rows: `docs/specs/renders.md` → Open questions owns retention. After the 12 batches below and in the sample loop, holding 2,914 batch rows and 650 images, `store.db` was 512 KB and `blobs/` 25 MB.

## Git

**Local candidates.** `main` and `master` are checked after `origin/*`, since an agent's scratch repository has no origin, and a clone's `origin/HEAD` is what names a different default.

## Configuration

**Required, and the only place.** A default directory and flags that overrode the file meant a project's setup could live in a command someone typed, an agent's guess, or a skill's fallback, and two people could render different things and not know. So there's one file, and a repository without it is told how to get one. `--native` isn't an exception to this: which browser this machine can use is about the machine, and a checked-in file shouldn't choose it for everyone.

**One file, in one place.** Every command that needs an environment must find the same one, or `render` and `review` disagree. `--config` and `--init-script` let them, so they went. A file at the Git top level does the job without a flag on each call.

**A build command in the config, only when asked.** This was once refused, since reading a command from a file lets a checkout run a shell, and rendering is otherwise safe on an untrusted one: stories run in a container with no network. But a project's build is a fact about that project, and retyping it is the friction `selfie` alone exists to remove. So it's in the config, and runs only for someone who asked for that build, by typing `selfie` or `--build`, and it prints first. What's given up: `selfie` in a stranger's checkout runs their command. `--no-build` is the way not to, and `selfie render`, `review`, and `ui` still never do it by themselves, so CI and agents can't run it by accident.

**A config can't name a file outside itself.** A checkout's config file isn't the user's choice in the way a flag is. A lexical path inside the checkout isn't enough, since a committed symlink can lead from it to a file or directory elsewhere on the machine. An init script is only ever run in the browser, with no network, and a Storybook is served on an isolated origin; keeping both paths physically inside is a small precaution at the cost of one check.

## End to end

**Measured 2026-11**, on a copy of dormouse's built Storybook (541 stories) in a scratch Git repository, on a Mac, in the pinned arm64 container, with `window.__ARGOS_SNAPSHOT__ = true` as the init script in `selfie.config.json`, and 6 stories at once.

| 541-story review | Exit | Wall | Render | Store | Compare | Diff |
|---|---|---|---|---|---|---|
| First, 512 added images, 29 unchanged | 1 | 72.3 s | 63.1 s | 8.9 s | 2 ms | 56 ms |
| Nothing changed, twice | 0 | 68.6 s, 70.1 s | 64.2 s, 65.7 s | 4.2 s, 4.1 s | 1 ms, 1 ms | 3 ms, 3 ms |
| 130 changed by a CSS color | 1 | 73.9 s | 66.6 s | 5.3 s | 1 ms | 1,656 ms |

The exit 0 row is from when dormouse's 2 `play` errors were advisories, which didn't change the exit code. Render is most of the time, as `docs/specs/render.rationale.md` found. Storing costs about 7.6 ms per image to decode and hash when it's already stored, and about 17 ms when it's new. A diff costs about 13 ms per changed story, for decoding two images, comparing 1.08 million pixels, and encoding. `approve` and `accept` take about 0.2 s on the same store, including on a batch of 541 whose directory had been deleted.

**The loop on the 30-story sample** takes about 4.8 s, of which render is about 4.3 s, storing about 280 ms, and comparing about 1 ms. A CSS color change touching 10 of the 30 added about 175 ms of diff work.

## Checking the build

**Keeping a separate observation.** A rebuild after a documentation edit might produce exactly the same bytes. Reusing those pixels is valuable. Reusing them after a component edit because nobody ran the build can make a regression pass. The file stamp lets Selfie recognize a rewritten preview even when the pixels stay identical. A build that preserves file stamps can be confirmed explicitly. Selfie cannot infer which paths participate in an arbitrary build command, so even an unrelated edit can prompt that check. The stamps stay out of the render key.

## Recording only if necessary

**Measured 2026-11**, as in [End to end](#end-to-end), in the real container, on a scratch repository and a new store. On a reused batch, "render" is hashing the built Storybook and reading the earlier batch's rows, about 20 ms for 333 files and 12 MB, so a built Storybook many times this size still costs little beside a render.

| 541-story review | Exit | Wall | Render | Store | Diff |
|---|---|---|---|---|---|
| First, 541 added | 1 | 71.8 s | 62.4 s | 9.0 s | 64 ms |
| Rendered again with `--no-reuse`, nothing changed, twice | 0 | 70.1 s, 70.5 s | 65.7 s, 66.0 s | 4.1 s, 4.1 s | 4 ms, 3 ms |
| Same SHA, all still added, reused, twice | 1 | 0.38 s, 0.35 s | 20 ms, 20 ms | 37 ms, 37 ms | 57 ms, 54 ms |
| New commit, nothing changed, reused, twice | 0 | 0.25 s, 0.25 s | 21 ms, 20 ms | 16 ms, 16 ms | 1 ms, 1 ms |
| One byte of CSS, 80 stories changed | 1 | 70.2 s | 64.0 s | 4.8 s | 1,130 ms |
| That built Storybook again, reused | 1 | 1.36 s | 22 ms | 15 ms | 1,086 ms |
| Filtered to 30, answered from the whole batch, twice | 0 | 0.25 s, 0.26 s | 23 ms, 22 ms | 12 ms, 13 ms | 1 ms, 1 ms |
| Filtered to 30, `--no-reuse`, to compare | 0 | 5.3 s | 4.8 s | 280 ms | 1 ms |

The estimate here was about 0.5 s, and the feature came in at about 0.25 s of wall time, of which about 85 ms is the review and the rest is starting Node.

**Reused results match a real render.** Two `--no-reuse` renders and three reused batches each held the same image hash, failure, and `play` error as the first render, on 541 of 541 stories. A reused review of the 80-story change listed the same stories, states, hashes, and pixel diffs as the render it reused.

**One byte can change nothing, and that's right.** Two one-byte edits of `iframe-*.css` made invalid values (`display:flew`, `background-colox`), rendered, and reported 0 changes: those rules are also in `pocket-chrome-*.css`, so the browser used the duplicate. `.bg-transparent` from `#0000` to `#000f` is valid in the last sheet loaded, and changed 80 stories. A miss only means a render happens: what it reports is the render's own answer.

**Do real built Storybooks reproduce? Yes, once two things are left out.** Measured by building each project repeatedly with no source change and comparing with `diff -r`, with `STORYBOOK_DISABLE_TELEMETRY=1`:

| Project | Builds | What differed |
|---|---|---|
| A minimal project, Storybook 10.6.5 and Vite 7.3.7: same directory, with `node_modules/.cache` cleared, and in a second directory with its own install | 4 | `project.json`'s `generatedAt`, every time |
| A copy of dormouse, Storybook 11.0.0-alpha.6 and Vite 8, 326 files and 546 stories, four of them with caches cleared | 6 | `project.json`'s `generatedAt`, every time. `manifests/components.html`'s `Generation took <strong>0.0s</strong>`, which read `0.1s` in some of them |

Without leaving these out, every built Storybook hashed differently and the feature would never have hit on rebuilt output. With them left out, all 4 and all 6 hash the same. In the real loop, `selfie review --build` running a real build of that copy reused the first render on every rebuild, including with its caches cleared, in about 3 s, of which about 2.8 s is the built Storybook. A one-line change to the copy's `.storybook/preview.css` rendered again, and putting it back reused the first render. That loop was measured before `docs/specs/render.md` → Render identity took over this hash, which kept the same exclusions.

**Why those two can't change pixels.** The worker only answers what the browser asks for, and no other file in either build names `project.json` or `manifests/components.html`, so no story loads them unless its own code fetches that path. So only those two exact pieces of text are left out, and the rest of both files still counts: a different `storybookVersion` in `project.json` misses, and so does the same text in any other file. If Storybook changes either format, the text stops matching and every built Storybook misses, which costs a render and nothing else.

**What this doesn't cover.** These are one machine's builds. A different machine doesn't share a local store anyway. `project.json`'s `userSince` didn't vary here, and would if Storybook's user cache were cleared, which would miss once. Webpack builds and builds with telemetry on weren't measured. A project whose build embeds its own timestamp or a Git SHA will miss every time it rebuilds: reuse then still helps when a build isn't rerun, and is otherwise no worse than rendering.

**All or nothing per build.** Knowing which stories a file can reach would take the built Storybook's module graph, and a wrong answer replays pixels a real render wouldn't produce.

**A failure is never replayed.** A story that timed out under load would otherwise fail forever on a built Storybook nobody changed, and the only way out would be a flag the agent has no reason to try. Only one more render is at stake.

**Which errors may be reused.** On dormouse's 541 stories, a real render's only errors were 2 `play` and the 2 `console` lines those same failures log. `play`, `console`, and `page` come from the project's own code, and the same built Storybook repeats them. A `play` error fails its story, and leaves an image, so rendering again wouldn't help, and Dormouse would otherwise pay a whole render on every review until it's fixed. `request` and the soft network `timeout` aren't reused: both can come from load, and neither is visible afterward, since a row doesn't record them. An allowed list means a new source starts out unreusable. The cost is that a project whose page always makes a failing off-origin request never reuses, and stderr names the story and the error. A `play` failure that depends on load is replayed too, which is a real gap: it stays a failure until `selfie render` renders again.

**A filter is answered only from a whole batch.** A whole batch holds every answer, and a filtered render is at most a few seconds, so it isn't worth a second key to remember one. On the 30-story sample a hit takes 0.25 s against 5.3 s, once a whole batch of that built Storybook exists.

**A batch's built Storybook isn't `render_keys`.** Those keys say what a later review may skip rendering, so they hold only a built Storybook's newest reusable render, and forget reused, filtered, and failed batches. `selfie ui` asked them first, and called all of those a different build. So a batch says for itself, by a hash of the built Storybook's own files, since the environment and the renderer's code don't change whether a story's page is the one in the image.

**Provenance is on the batch, and the key is local.** `reused_from_batch` is a fact about the batch, which the UI, and later `trust`, both want, so it's read with the batch, with no second lookup. `render_keys` is only what this machine rendered, which nothing in the cloud needs. It must outlive a pruned batch directory, and in `store.db` it lives and dies with the batches it names. After 15 batches here it held 2 rows.

**A column added to `render_batches`, against the rule.** `docs/specs/store.md` → Open questions allows only new tables and indexes until migrations are decided, and `CREATE TABLE IF NOT EXISTS` can't add a column. It was made anyway since no project database holds this schema yet, and a separate table was the alternative. On a copy of an older store, `selfie review` renders and then fails with exit 2, `table render_batches has no column named reused_from_batch`, and `accept` fails with `no such column: reused_from_batch`. Anyone with a store from before this has to delete it.

**Renaming tables and columns, against the same rule.** Calling a run a render batch renamed `runs`, `run_snapshots`, and `run_storybooks`, and columns such as `goldens.run_key`, `render_keys.run_id`, and `note_sessions.latest_batch`. `CREATE TABLE IF NOT EXISTS` leaves an older store's tables as they were, so `selfie render` on one stops with an error such as `table note_sessions has no column named latest_batch`. Nothing was published and no project database existed, so anyone with an older store deletes it rather than this carrying a migration, and the error says so: a missing column reads as `old-store`.

**`scale`, another column on `render_batches`.** The same exception, for the same reason, and it comes in the same unmerged stack, so it breaks no store that `reused_from_batch` hadn't already. It's a fact about one batch that every viewer wants with the batch, so a separate table would only add a lookup.

**A batch at this commit needs no copy.** A review repeated at one commit used to copy every row into a new batch, for nothing. A new commit still needs its own batch, since approvals are per commit, and so does a tree that became dirty or a change of branch, since a batch records both.

**The newest real render wins.** Pointing a key at the newest reused batch would let `reusedFromBatch` name a batch that rendered nothing, so reuse never chains. Forgetting a key after a bad render means `--no-reuse` can't uncover a deterministic failure only to have the next review hide it behind an older pass.

**What a reused batch can't change.** It's still only as good as its built Storybook. A clean tree with a stale gitignored build records stale pixels against the new SHA whether or not it renders, so reuse neither fixes nor worsens [that open question](cli.md#open-questions).

**What copying rows costs.** Each reused batch writes 541 rows. A review of this feature estimated about 450 MB a year at 50 hits a day. In the store above, `renders` held 5,560 rows in 376,832 bytes by `dbstat`, or 68 bytes a row including page overhead and 2 stories' `play` messages, which comes to about 670 MB for the same 18,250 batches. Either is small beside D1's 10 GB, and these rows are local, but it has no bound, as `docs/specs/renders.md` → Storing only what changed says of every batch.

## selfie alone

**Building only on the way up.** Later builds are the agent's own, with `--build`, since a page must not be able to run a shell. The config is read first, since a bad one would otherwise cost a whole built Storybook to find out.

**Opening a browser here, and not from `selfie ui`.** `selfie` alone is what a person types to look at something. `selfie ui` is also what an agent runs, and a browser opening on it would be a surprise. A terminal is what tells a person from the rest.

## As a Dor Tool

**Taking the key out of the environment.** Whoever holds it can speak for Selfie to the terminal, such as to open a file, and `buildCommand` is the project's own code.

**Not `dehydrate`, `save`, or `state`.** Notes and decisions are kept as they're made, so there's never anything unsaved to ask about. `dehydrate` would let the terminal stop Selfie out of sight and run the same command again later, which for `selfie` alone builds the Storybook again, and could stop a render.

**Writing the message to the terminal here.** `@dor-tools/api` makes the message, but leaves where it goes to the Tool: Selfie opens the controlling terminal for it, since stdout is its JSON.

## Flakes

**Why a command, when `review --baseline` already compares two batches.** That records batches, and compares just two, and a batch keeps only a render's `play` errors. So the network wait on two stories showed as one line naming one of them, and nothing showed for a play failure that came and went. Measured on this repository's 134 stories, 2026-11: comparing four whole batches that way took about 3 minutes, and gave no way to see the rest.

**What counts.** A `console` or `page` error in every render is the project's own code being wrong in the same way, which isn't a flake. In only some renders, it's a flake. A `timeout` or a `request` error counts even in every render: the image may be the same each time so far, but it only got there by running out the wait. A `play` error counts even in every render too, since `review` blocks on it (What blocks), and an agent takes exit 0 as done. Onboarding Dormouse's 655 stories, 9 whose play functions threw in every render exited 0 with nothing said, and the agent concluded they passed.

**A directory per run, kept a day.** One reused directory, emptied when a run began, let a second run for the same repository, from any worktree, delete a run's renders part way through and write its own in their place: the first run then compared another build's images with its own, and reported a flake that wasn't there or missed one that was. A day outlasts an agent's measure, fix, measure cycle within one task, and is how long a render directory left by a crash lasts (Output directories). A run's directory holds every story's PNG for every render, so a day of repeated runs on a large Storybook holds that many copies.

**What the first real use found.** 31 of 134 stories differed across four renders, and two more ran out the network wait in every one. The causes were few. Each count is from the measure that found it, since each fix let the next one show:

| Stories | What differed | Cause |
|---|---|---|
| 21 | Whole pages, delta 255 | A Primer pane with a named width, which came out at 256 or 296. Numbers fixed it. Primer does limit a named width by the window, which is the likely way, but a probe of `innerWidth` on a plain page never read small, so why isn't pinned down |
| 2 | The network wait, every render | A renderer bug: a directory with no `index.html` was never answered |
| 7, and more on later measures | 8 to 18 pixels, delta 1, at the corners of images | A background showing through a rounded border's antialiased edge. With `background: none`, these were gone across 8 renders, and the corners stayed rounded |
| 2 | One image, below the fold, delta up to 248 | `loading="lazy"` and `decoding="async"`, which the renderer now handles for any project |
| 1 | 30 px bands at the top and bottom of a scroller, delta 9, only under load | A real bug: centering ran once the shown image had a size, so where it landed depended on which image loaded first |
| 1 | A play failure, in 2 of 5 renders | `findByRole` retried finding a dialog's text box, and not asserting it's visible |

So the skill says to look at pictures and group first, since working down the list by story would have meant the same fix 21 times. It's why the skill's table is by symptom too.

**A skill's table comes from real cases.** A list of everything that could flake reads well and sends an agent looking for causes that aren't there. Some rows came from the renderer's own design, such as what it already freezes, and those say so.

## Package

**`selfie.dev`.** `selfie` on npm is an unrelated package, and the `@selfie` scope is someone else's, so the name is the site's domain.

**`npx selfie.dev`, never a bare `selfie`.** An agent handed `selfie image <hash>` in a project that runs Selfie through npx finds no `selfie`, and its natural next try, `npx selfie`, downloads and runs that other package, which takes pictures with the webcam. `npx selfie.dev` runs a project's own copy where there is one, even offline, and downloads Selfie where there isn't, so it's right everywhere but where npm refuses to start it (below). The command itself can't be `selfie.dev`: tested 2026-12-24 on Windows 11, PowerShell and `npx` both took `.dev` for a file's extension and asked which app should open the file, and `npx` exited 0 having run nothing.

**`--force` only after `EBADDEVENGINES`.** npm documents that it checks a project's `devEngines` before `install`, `ci`, and `run`, but a bug makes it check before every command, `npx` included, so `npx selfie.dev` fails before Selfie starts wherever `devEngines` names pnpm, or a Node other than the one on `PATH` (issue #280). The fix is https://github.com/npm/cli/pull/10302, unmerged as of 2026-12-27. Tested that day with npm 11.21.3, `npx --force selfie.dev` gets past it, still runs a project's own copy where there is one, and warns only on standard error, so JSON on standard output stays whole. It isn't what every command says, since `--force` relaxes npm's other checks too. The other ways cost more: `pnpm exec selfie` fails where Selfie isn't installed, which leads to `npx selfie`, and the review page and the cloud don't know a project's package manager. Editing `devEngines` would weaken a project's own guard. The prompt says it too, since the first command it gives is one that fails, before an agent has the skill. Remove the workaround once the npm versions that come with supported Nodes have the fix.

**JavaScript, at the same paths.** Node strips no types from a file under `node_modules`, so the TypeScript the repository runs can't be what's published. Every source file is erasable syntax only, so Node's own `stripTypeScriptTypes` makes each one JavaScript, and nothing needs a bundler. Keeping each at its path keeps what it finds from its own location: the skills beside `cli/src`, the review UI's built client at `ui/dist`, and the render worker the container mounts from beside `render/src`. A published renderer's render identity is its own (`docs/specs/render.rationale.md` → Render identity).

**Node 24.** The repository needs Node 26 to run TypeScript as it is. Published as JavaScript, a full `selfie review` of this repository's Storybook ran on Node 24.22.3, which is what Dormouse pins, so a project needn't change its Node to use Selfie.

**24.7.0, not 24.0.0.** A push or a pull goes only under the post-quantum key exchange `X25519MLKEM768` (`docs/specs/sync.rationale.md` → Commands). 24.5.0 is the first Node 24 to bundle OpenSSL 3.5, and so the first that can do it: tested 2026-12-03 against a server offering only `X25519MLKEM768`, 24.4.1 fails the handshake, and 24.5.0, 24.23.0, and 26.13.1 complete it. 24.5.0 and 24.6.0 fail with `ERR_SQLITE_ERROR` when they open a store, though, and 24.7.0 passes `cli/scripts/check-npm-package.sh`, rendering a story.


**Staged, then approved.** A tag starts a release, but publishing still needs a maintainer's 2FA, on npmjs.com. So a workflow or a tag gone wrong can't put a version in front of every project that installs Selfie, and the approval is a last look at what's about to go out.
