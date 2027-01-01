# CLI

> Status: built — the `selfie-cli` library and the `selfie` binary, with every command in `## Commands`, on the local store. `docs/specs/sync.md` owns `push`, `pull`, and what a remote adds.
>
> - See `docs/specs/glossary.md` for batch, render, reference, baseline, decision, and environment.
> - Owns local data's layout, each command's checks and exit code, and the shape of what they print and return. `docs/specs/renders.md` owns what a batch, a decision, and an approval are. `docs/specs/render.md` owns render. `docs/specs/store.md` owns images.

## Commands

Source of truth: `cli/src/cli.ts`, `cli/src/document.ts`, and `cli/src/main.ts` for signals; the real binary's tests are in `cli/test/binary.test.ts`. `selfie --help` lists every flag.

| Command | Does |
|---|---|
| `selfie` | Opens every story of a built Storybook, running, to look at, save, and write notes on, or says how to get there ([selfie alone](#selfie-alone)) |
| `selfie render` | Always renders a built Storybook and records a batch, and judges nothing |
| `selfie flakes` | Renders a built Storybook several times, and prints what wasn't the same each time ([Flakes](#flakes)) |
| `selfie skill <name>` | Prints a guide for a coding agent ([Flakes](#flakes)) |
| `selfie review [<batch>] [--compact]` | Prints the diff of a batch against what history has approved. With no batch, uses the one for this built Storybook, and records one [only if necessary](#recording-only-if-necessary). See [Compact review](#compact-review) |
| `selfie image <hash>` | Exports the pixels named in a note ([Image](#image)) |
| `selfie diff <batch> <story>` | Paints what one story the batch changed differs by, as a PNG, and prints its path ([selfie diff](#selfie-diff)) |
| `selfie approve <batch>`, `selfie unapprove <batch>` | Approves what a batch changed, added, or removed, or undoes what's approved there, with `--all` or `--story <pattern>` |
| `selfie push`, `selfie pull` | Sends a batch to a remote, and takes the decisions a commit reaches, and its base, or a batch by its ID, from one (`docs/specs/sync.md`) |
| `selfie ui [<batch>]` | Serves the review UI until stopped, and prints its URL ([ui](#ui)) |

- **Must print exactly one document on stdout, whatever happens short of a signal ending it,** and everything for people on stderr, including a review's one line of timings. A command that couldn't run prints `{ "error": { "code", "message" } }`, and, when a remote refused, the error code it logged that under as `id`, which stderr shows as `Error code: <id>`. `--help` prints usage.
- **Must use these exit codes:**

| Code | Meaning | Examples |
|---|---|---|
| 0 | Nothing blocks | A review with no blockers, a batch recorded, even with failed stories, a diff painted, a decision recorded, `ui` stopped by a signal |
| 1 | The command ran, and something blocks | A review listing anything in `blockers`, or showing any difference from a `--baseline`, a `--story` pattern on `approve` or `unapprove` that matched nothing |
| 2 | The command couldn't run | Not a Git repository, no commits, no Storybook, no Docker, no `selfie.config.json`, a store from before a schema change, a failed `--build`, a bad flag, an unknown batch, `--story` matching no story at all, a `diff` of a story the batch didn't change, a `ui` that can't start |

- **Must take a story pattern as `docs/specs/render.md` → Render defines it:** an ID, where `*` matches any run of characters.
- **Must stop on the first SIGINT or SIGTERM.** A render stops its worker and its container (`docs/specs/render.md` → Render), and a command that serves stops serving. A command still running 10 seconds after the signal is ended by it, with no document and the signal's own exit status (rationale).

## Library

Source of truth: `cli/src/index.ts`; tests in `cli/test/library.test.ts`.

`selfie-cli` exports what a UI needs, in plain data with no printing and no exit codes:

| Export | Does |
|---|---|
| `openProject({ cwd, env })` | The repository's `Project`: its `repo`, `home`, `directory`, `renderKeys`, `reviews`, `store`, `storybooks`, `derived`, `batches`, and `close()` |
| `renderBatch(project, options)` | Returns a `RenderBatchResult`: the `batch`, `dirtyPaths`, `warnings`, and `timings`. `options.onProgress` is `render`'s (`docs/specs/render.md` → Render) |
| `review(project, options)` | `options` is a `batch`, or what `renderBatch` takes. Returns a `ReviewResult`: the `comparison`, `given`, `dirtyPaths`, `differences`, `failures`, `hunkMergeDistance`, `warnings`, and `timings` |
| `reviewHashOf(comparison, includeDecisions = true)` | With the default, the hash for `decide`'s `reviewHash`. For the implicit `"all"` check, the CLI calls `project.reviews.remember(comparison.batch.id, reviewHashOf(comparison, false))` after reviewing against approvals. A library caller can do the same. Calling `review` alone leaves the remembered hash untouched |
| `decide(project, { batchId, decision, actor, stories, reviewHash? })` | `stories` is `"all"`, patterns, or `{ targets }`: exact stories and image hashes, for a caller that showed them, refused whole with `stale-decision` if any isn't a changed or added image the batch holds, or a removed story of it, with a null hash. Returns `decided`, `skipped`, `unmatchedPatterns`, and the `comparison` after it. It compares twice, and reads unchanged rows only for patterns |
| `summarizeBatch(comparison)` | Returns `blockers`, `counts`, `inFilter`, `undecided`, `failed`, `removed`, and `notRendered` |
| `isDecidable(state)` | Whether a render in this state can take a decision (`docs/specs/renders.md` → Compare). Defined in `selfie-store` |
| `compareAsReviewed(project, batchId, options)` | A batch compared with what history has approved |
| `resolveRenderSettings(repo, { native })`, `gitUserEmail(repo)` | What the commands use for these |
| `project.checkBuild({ dir, hash, gitSha, dirty, mode })` | [Checking the build](#checking-the-build). `inspect` returns whether rendering can proceed, with no write. `check` refuses stale output and remembers fresh output. `confirm` remembers the caller's choice |
| `SelfieError` | Has a `code`, so a caller can tell cases apart without reading its message |

Exact targets and their optional `goldenHash` follow `docs/specs/renders.md` → Decisions.

- **Must keep facts in results and compute verdicts.** A result never says what needs attention: `summarizeBatch` does, from a comparison, so a verdict can be recomputed after any decision.
- **Must keep command wording out of results.** `next` steps and refusal messages are built in `cli/src/document.ts`, and a refusal holds fields such as `stories` and `outsideFilter`.
- **Must keep printing and exit codes in `cli/src/cli.ts`.**
- **Must take the types the review UI also reads from `selfie-ui/app`, with `import type`**, so each has one definition and nothing is loaded for them: `PixelDiff`, `Attention`, and the reasons.

## Local data

Source of truth: `cli/src/paths.ts`, `cli/src/project.ts`; tests in `cli/test/units.test.ts`.

`<home>` is `$SELFIE_HOME` if set, and otherwise `~/.config/selfie`.

```
<home>/<slug>/
  store.db                               SQLite, per docs/specs/store.md, with local tables for render keys and reviewed pairs
  blobs/images/<image hash>              Filesystem blobs, per docs/specs/store.md
  blobs/derived/<current>/<golden>/<tag> A pair's record, per docs/specs/store.md -> Derived blobs, from selfie review, selfie push, or a page of selfie ui
  batches/<batch id>/stories/<name>/*.png     current and golden, from selfie review, and diff, from selfie diff
  batches/<batch id>/against/<baseline>/stories/<name>/*.png     the same, for a --baseline
  images/<uuid>/image.png, crop.png      Image export and optional selection, from selfie image
  render/<uuid>/                        One render's output, deleted when recording ends
  flakes/<uuid>/<n>/, flakes/<uuid>/diffs/    One run of selfie flakes: each render's output, and its diff images
```

```
<home>/local-storage.db                  SQLite: what pages of selfie ui keep, for every project, per docs/specs/ui.md -> Kept
```

- **Must report a store `initStoreSchema` refuses as older, or whose CLI tables lack a column, as `old-store`, and point to the reset instructions** (`OPERATIONS.md` → Resetting a project store). **Must report one it refuses as newer as `newer-store`, and say to update Selfie.**
- **Never read `<home>/d1.env`**, or anything else in `<home>` that isn't under a project's slug, or `local-storage.db` and its `-wal` and `-shm`.
- **Must make a slug of only `[a-z0-9-]`**, so it holds no separator or dot, can't climb out of `<home>`, and can't be a file there such as `d1.env`. It is the readable origin, cut to 80 characters, then 8 hex digits of the normalized origin's SHA256, so `a/b-c` and `a-b/c` stay apart.
- **Must normalize an origin to its lowercased host and path, with no scheme, credentials, port, trailing slash, or `.git`**, so an SSH and an HTTPS clone share a store, and a token in a URL reaches no path, document, or log. The origin goes no further than the slug.
- **Must use `local-<16 hex digits>` of the Git common directory for a repository with no origin**, so its worktrees share a store.
- **Must create a project's directory private to its user**, since it holds screenshots of what may be a private repository.

## Review

Source of truth: `cli/src/review.ts`, `cli/src/diff.ts`, the differ in `ui/src/shared/differ/`, records in `ui/src/shared/derived.ts`, `paintDiff` in `ui/src/shared/diff-image.ts`, `cli/src/png.ts`; tests in `cli/test/commands.test.ts` with a stand-in for `render`, and `cli/test/review.container.test.ts` with the real one.

A review of a named batch starts at step 6. `selfie render` is steps 1 to 5, always renders, and prints what it recorded. Otherwise, in order, a review:

1. With `--build`, runs the config's `buildCommand` in a shell. Its stdout goes to stderr. **Never guess a project's build system.** **Never use a shell for anything else.**
2. Reads HEAD and the working tree and checks [the build](#checking-the-build).
3. Unless that exact built Storybook [already rendered](#recording-only-if-necessary), renders the config's `storybookDir` in a new render directory, with `--story` patterns, and the project's [init script](#configuration).
4. Checks HEAD and the recognized build are still the same.
5. Unless a batch [already says all this](#recording-only-if-necessary), begins a batch recording whether the tree was dirty, its branch, and any filter. Stores each PNG with `Store.putImages`, which keeps new ones as WebP, or takes an earlier render's rows, and records and finishes the batch with `RenderBatches`. Rows carry the failure message and the `play` error.
6. Compares the batch with `--baseline`, or else what history has approved (`docs/specs/renders.md` → Approvals).
7. Exports images and pixel diffs for what isn't unchanged, keeps each changed pair's record, and prunes [output](#output-directories). It paints no diff image: [`selfie diff`](#selfie-diff) does, when asked.

- **Must take `blockers`, `counts`, and the exit code from what this review compared with**, so a `--baseline` answers its own question, and says nothing about what history has approved.
- **Must refuse a named batch with any flag for making a batch**, since it's already recorded.
- **Must take `--baseline` as a batch ID, or else anything Git resolves to a commit, whose ancestors' approvals it means**, and fail with exit 2 if there's no such finished batch in an environment of this one's kind (`docs/specs/renders.md` → Environment kinds) or no such commit.
- **Must refuse a `--baseline` that names no batch and no commit, and a config any step refuses, before step 1**, so a typo builds, renders, and records nothing.
- **Must keep `--baseline` to this one review.** It changes nothing about the batch: `selfie approve` still compares with what history has approved, and its exports go under `batches/<batch id>/against/<baseline>/`. It exits 1 if anything differs, even when every image is approved, since the question was what differs (rationale).
- **Must do diff work only on a `changed` render.** An `added` or `removed` one exports its one image, and an unchanged one nothing. A failed one exports the image it left, if it rendered that far.
- **Must keep each changed pair's record in the local store, and report the `PixelDiff` of one it already keeps, if `readRecord` can read it, without running the differ** (`docs/specs/system.md` → A pair's record), whether or not it's a `--baseline` review, so `selfie push` and `selfie ui` have it, and a review of a batch already reviewed diffs nothing (rationale). **Never paint a diff image in a review** (rationale).
- **Must write every exported image as a PNG, whatever the store keeps**, so a document's paths stay what they say and any agent can open them.
- **Must report what changed as hunks:** rectangles of each image that correspond and differ, with everything outside them matching once what's between them is lined up, found by a recursive 9-slice in `ui/src/shared/differ/hunks.ts` (rationale).
- **Must make hunks depend on the two images alone**, so the same pair always gives the same hunks, and a decision or a cache can rely on it.
- **Must treat rows, and blocks of content, as the same only if their pixels are identical**, so the hash that finds candidates can never change a hunk or a kind (rationale).
- **Must keep `hunkMergeDistance` to grouping what's shown**, as `hunkGroups` in the document, and to which crosscuts the review page offers as one (`docs/specs/ui.md` → Screens), and never let it change a comparison, a diff image, or what a decision is on (rationale).
- **Must say what each hunk's difference is, as its `kind`: `moved`, `spacing`, or else `changed`**, worked out in `ui/src/shared/differ/explain.ts` from the two images alone (rationale).
- **Must call content moved only if an identical block of it is in the golden, at least 9 pixels of it, each block used once, wherever in the image it was**, since what went sideways is two hunks: one that lost it, and one that gained it (rationale).
- **Must call rows spacing only if they're one color all the way across, that color is the image's background or the row just outside the hunk, and there are no more of them than the hunk's two sides differ in height by**, so a new solid banner is `changed` (rationale).
- **Must count as changed whatever moves and spacing don't account for: any pixel that comes out different when the current side is rebuilt from what was matched, and all of what the golden had that matched nothing**, so that nothing can vanish by being called moved.
- **Must claim a hunk's moves only if that leaves fewer pixels unexplained than comparing it in place, and must then not let any other hunk use its blocks** (rationale).
- **Must never let `kind` change what blocks, or what a decision is on.** A render with only moves and spacing needs a decision like any other (rationale).
- **Must compare a hunk in place from its top left, past spacing, and count what only one image has as changed**, whether rows or columns, so images of any two sizes have stats and a diff image.
- **Must mark a seam for a hunk with nothing different in the current image, because something was only taken away**, one row where it was, in the color of what happened to it, so every hunk has a place in the current image.
- **Must make the diff image from the current image, faded to light gray, with changed pixels solid `#ff0050`, what moved tinted `#0969da` both where it landed and where it left, and spacing solid `#ffd666`.**
- **Must give, with each diff, its mask: a byte per pixel of the current image, row by row.** Its low two bits are the color it's painted solid: 0 for none, 1 changed, 2 moved, and 3 spacing. Above them, at 4 apiece, is how many times the moved tint lies over that, up to 2. `paintDiff` draws the diff image from the current image and the mask alone (rationale).
- **Must treat a render's unusable file as that story's failure**: a manifest path outside the render directory, a path that isn't a regular file, or a PNG the store refuses. Other stories continue.
- **Must fail with exit 2 if HEAD moves during the render, or if no story was rendered**, since one Git SHA must describe the batch, and a typo must not pass.
- **Must record a batch as dirty if the tree had changes either before or after the render.** Ignored files don't count, so a gitignored `storybook-static` doesn't dirty the tree, and neither does a stale one (rationale).
- **Must not call a story removed when `--story` left it out.** Such stories are counted in `filter.notRendered`, and are not in `differences`, `counts.removed`, or `blockers`, and take no decision. A removed story matching a pattern still is.

### What blocks

Source of truth: `summarizeBatch` in `store/src/core/summary.ts`.

- **Must exit 1 if `blockers` isn't empty.** Each entry has a `story`, a `reason`, and a `detail` holding the fact behind it, if there is one:

| List | `reason` | When | `detail` |
|---|---|---|---|
| `blockers` | `failed` | The story failed to render, its image was unusable, or its `play` function threw (rationale) | The failure, such as `play: …` |
| | `changed-unapproved`, `added-unapproved` | Its image is [undecided](glossary.md): never approved, or its approval undone | |
| | `removed` | It has a reference, this batch doesn't have the story, and that isn't approved | |
| | `pattern-unmatched` | A `--story` pattern matched nothing, while another did. `story` is null | The pattern |

- **Must not list what's approved**: it is still in `differences`, with its `decision`, for the batch it was approved on. A later batch finds it as the reference (`docs/specs/renders.md` → Approvals).

### Checking the build

Source of truth: `cli/src/builds.ts`, `renderAndRecord` and `runBuild` in `cli/src/review.ts`, and `cli/test/reuse.test.ts`.

- **Must check a recognizable build before rendering or reusing it**, including a filtered batch. A named batch never needs this check. An unhashable build or one without `iframe.html` has no observation.
- **Must refuse with `stale-build` if the last observed output is unchanged and HEAD or the working tree has changed**, unless confirmed. The output is its Storybook hash and the file stamp of `iframe.html`. The source is HEAD and the names and file stamps of the modified, staged and untracked files, including files in untracked directories. A stamp covers modification time, change time, inode and size. Deleted paths have no stamp. Keep one observation per resolved build directory in the local store's `observed_builds` table (rationale).
- **Must on first use refuse an unconfirmed build whose `iframe.html` predates HEAD's last move**, using the commit time if there is no reflog.
- **Must accept a successful `--build` or an explicit `--no-build` as confirmation of that output for the current checkout** on `render` and `review`. They are mutually exclusive. The library's `build: false` confirms existing output and omitting `build` checks it. Starting `selfie` alone confirms the build once at startup. Renders from a page still check for later changes.
- **Must fail with `head-moved` if a build command changes HEAD and with `stale-build` if a recognized build or its render identity changes during rendering**, before recording a batch. Confirmation never overrides these checks.

### Recording only if necessary

Source of truth: `replay` and `renderFresh` in `cli/src/review.ts`, `renderIdentity` in `render/src/identity.ts`; tests in `cli/test/reuse.test.ts`, `render/test/identity.test.ts`.

A review recognizes a built Storybook that already rendered, and skips rendering and storing. Otherwise it records that render's image hashes and `play` errors in a new batch. Everything else about a review stays: the batch has this review's Git SHA, dirtiness, branch, and filter, and it compares, exports, exits, and can be decided on like any other. Docker isn't needed for this, since nothing starts.

- **Must show the existing batch and record nothing when one at this commit came from that render with the same dirtiness, branch, and filter** (rationale).
- **Must recognize a built Storybook only by `renderIdentity` (`docs/specs/render.md` → Render identity)**, of the config's `storybookDir` after any `--build`, with the environment, the init script, and `settleMs`.
- **Never reuse a batch where a story has no image**, including an image the store refused, however many times it fails (rationale).
- **Never reuse a batch where any story has an error other than `play`, `console`, `page`, or `viewport`, or where render warned of anything** (rationale). Those are the project's own code, so the same built Storybook repeats them, and reuse keeps a `play` failure as a failure. A `viewport` error always comes with a warning, which reuse wouldn't repeat. Everything else, such as `request` and the soft `timeout`, might not happen next time.
- **Must keep only the newest real render of a built Storybook, and forget the built Storybook if that render can't be reused**, so a forced render that fails isn't hidden by an older one that passed.
- **Must not remember a render if the built Storybook's identity changed while it rendered**, since nothing describes those images.
- **Must always name a batch that really rendered:** a reused batch is never itself remembered, so reuse doesn't chain.
- **Must answer a filtered review only from the built Storybook's whole batch, by the filter, and never remember a filtered render or forget one because of it.** `filter`, `warnings`, and `blockers` come out as a render's would, and a filter matching nothing still exits 2.
- **Must always render in `selfie render`.** That render still updates what's remembered, so it is also how to replace one, and a later review shows the batch it recorded.
- **Must make it visible:** `batch.reusedFromBatch` (`docs/specs/renders.md` → Render batches), which is `reusedFromBatch` in `review`'s document; one line on stderr; and the batch screen (`docs/specs/ui.md` → Screens).
- **Must say why on stderr when a plain render of every story can't be reused**, naming the story and the error, since that's how a project finds out why it never hits.
- **Must keep the built Storybook that rendered each new batch, reused or filtered or failed or not, named by `storybookHash` (`docs/specs/render.md` → Render identity), unless it changed before it could be kept**, so `selfie ui` can open the very build that rendered a batch (`docs/specs/store.md` → Built Storybooks, rationale).
- **Must keep the bytes it read for that hash**, so a built Storybook rewritten meanwhile can't be kept under another's name, **and must not fail a batch for failing to keep its built Storybook**, since the batch is sound, and only its stories' links are lost.
- **Must keep what's remembered in one table in the local `store.db`, `render_keys(key, batch_id)`, reached only through `Project.renderKeys`' `find` and `remember`, and out of the store's schema**, so D1 has no counterpart and a pruned batch directory loses nothing.

### The document

Every path is absolute, and names a file that exists until it is pruned.

| Field | Meaning |
|---|---|
| `schemaVersion` | 2 |
| `reviewHash` | The comparison for `--review`, null with `--baseline` |
| `batchId`, `gitSha` | The batch, and what it was recorded against |
| `reusedFromBatch` | The batch that really rendered these images, or null if this one did ([Recording only if necessary](#recording-only-if-necessary)) |
| `dirty` | Whether the tree had changes when the batch was recorded |
| `dirtyPaths` | Up to 20 of those changes, each a path from the Git top level as it is, unquoted, and a rename as both its paths. Empty for a named batch, since only the fact is stored |
| `comparedWith` | What this review compared with: `source`, one of `approvals` or `given`, and with `given` its `sha`, or its `batch` if it's a batch |
| `environment` | Its ID |
| `filter` | `patterns` and `notRendered`, or null with no `--story` |
| `counts` | `stories`, `unchanged`, `changed`, `added`, `removed`, and `undecided` |
| `blockers[]` | `story`, `reason`, `detail` |
| `differences[]` | `story`, `state`, `decision`, `imageHash`, `goldenHash`, `current`, `golden`, `pixelDiff`, `hunkGroups` |
| `failures[]` | `story`, `failure`, and `current`, the image it left, or null |
| `warnings[]` | The manifest's |
| `next[]` | What to do next, in words and commands, including `selfie diff` for a picture whenever anything is `changed` |

`pixelDiff` is `{ current, golden, hunks, changedPixels, movedPixels, spacingPixels, totalPixels, boundingBox, firstChanged, maxChannelDelta }`, where `current` and `golden` are each image's `width` and `height`, each of `hunks` is `{ current, golden, kind, changedPixels, moved }`, each of whose `current` and `golden` has that image's `x`, `y`, `width`, and `height`, and each of whose `moved` is `{ current, golden }`, the box of a block that landed in this hunk and the box it was in. A hunk that only lost something to another hunk is `moved` with no `moved` entries. `totalPixels` is the larger image's, `changedPixels` includes what only the golden has, `movedPixels` counts what landed, `spacingPixels` counts both sides' spacing, `boundingBox` and `firstChanged` are of changed pixels, or of the hunks if none changed, `firstChanged` is in reading order, and `maxChannelDelta` is 0 if no pixel compared. It is null unless `changed`. `hunkGroups` is `{ current, golden, kind }`, where `kind` is the most that any of the group's hunks is: `changed`, then `moved`, then `spacing`.

- **Must keep a difference's hashes**, so a UI can cache images by content.
- **Must raise `schemaVersion` whenever a field is taken out or changes meaning.** 2 took out each difference's `diff`, the path of a diff image, which `selfie diff` paints on demand.

### Compact review

Source of truth: `compactReview` in `cli/src/document.ts` and `cli/test/agent-review.test.ts`. See `docs/specs/system.md` → Diffs and grouping.

- **Must keep the full review's verdict, counts, exports and review hash with `--compact`.** Its document has `format: "compact"`, `schemaVersion: 1`, `blockerCount` before grouping, and `individualBlockers` and `individualDifferences` in place of `blockers` and `differences`.
- **Must list exact repeated changes among undecided stories as `groups`**, each with its kind, story IDs and one example's story, image paths and boxes on both sides. The library's `Difference.hunkKeys` holds the keys from the diff record. The CLI omits those keys.
- **Must count a story once in `groupedStories` and omit it from the individual lists only if every hunk belongs to a group.** A story with even one extra hunk stays in full. A group takes no decision. When stories are grouped, `next` directs the caller to the full review.

### selfie diff

Source of truth: `diffStory` in `cli/src/review.ts`, `buildDiffDocument` in `cli/src/document.ts`; tests in `cli/test/commands.test.ts`.

`selfie diff <batch> <story> [--baseline <commit-or-batch>]` paints the highlight `selfie review` leaves out, for an agent that wants to look at one.

- **Must take one batch and one exact story ID, not a pattern**, since it paints one story, and compare them as `selfie review` would, with what history has approved or with `--baseline`, taken as review takes it.
- **Must paint only a story that's `changed` in that comparison**, and refuse anything else, such as an added, unchanged, or unknown story, with `not-changed` and exit 2, since there aren't two images.
- **Must paint the diff image as a review describes it, with `paintDiff`, from both images in the local store**, as a PNG at `diff.png` in the story's directory, beside the images a review of the same comparison exports, replacing any there, and then prune [output](#output-directories). A pruned batch works, and gets a directory again.
- **Must report the `PixelDiff` of the record the store keeps, if `readRecord` can read it, and otherwise the differ's, which it then keeps**, so it says what `selfie review` said. The differ runs either way, for the mask.

It prints `{ schemaVersion: 1, batchId, story, comparedWith, imageHash, goldenHash, diff, pixelDiff }`, with `comparedWith` as in [The document](#the-document) and `diff` an absolute path. It exits 0 once the PNG is written.

## Image

Source of truth: `cli/src/image.ts`, `cli/test/image.test.ts`, and `cli/test/sync.test.ts`.

- **Must take one full lowercase image hash and export exactly those pixels as a PNG**, independently of any review, decision, current build or batch directory. `selfie image` prints `schemaVersion: 1`, `imageHash`, `width`, `height`, the absolute `path`, and `crop`, null unless requested.
- **Must keep the whole image and also give `crop` with its own PNG path and box for `--box x,y,width,height`** in image pixels. Accept only nonnegative integer coordinates and positive integer dimensions wholly inside the image. A bad hash or box is `usage`.
- **Must check the decoded pixels against the requested hash before exporting**, with `corrupt-image` on a mismatch or undecodable file and `missing-image` on a local miss without a remote. See `docs/specs/sync.md` → Pushing and pulling.
- **Must use a fresh directory under `images/` for each export and prune previous image exports over 24 hours old** on the next export.

## Output directories

Source of truth: `cli/src/project.ts`.

- **Must keep every fact about a batch in the store**, so that deleting a batch directory loses nothing but the exported files: a pruned batch can be decided on, and its images come from `Store.getImage`.
- **Must give each review its own render directory and batch directory, named by UUID**, so concurrent reviews can't touch each other's files.
- **Must delete a render directory when its review ends, however it ends.** A later review deletes one over 24 hours old, left by a crash.
- **Must keep the newest 20 batch directories, and delete older ones at the end of each review and each `selfie diff`** (rationale). A batch is never deleted from the store, per `docs/specs/renders.md` → Open questions, and an image's blob stays with it.

## Approve and unapprove

Source of truth: `decide` in `cli/src/decisions.ts`.

`selfie approve` approves, and `selfie unapprove` undoes an approval (`docs/specs/renders.md` → Decisions). Rejecting isn't a decision: it's the review UI's, which writes a note (`docs/specs/feedback.md` → Rejecting).

- **Must decide on exactly the batch's `changed`, `added`, and `removed` renders selected by `--all` or `--story`, and require exactly one of those.** Unchanged images get no decision. Failed ones have no image, and are listed under `skipped`, as is what `unapprove` selected that isn't approved here. A story its filter left out isn't selected.
- **Must check `--review <reviewHash>` against the fresh comparison used to choose targets**, with either selector. `reviewHashOf` covers the batch ID and each in-filter difference or failure in comparison order, with story, state, current and golden hashes and decision including actor and time. It excludes unchanged stories and local paths. So any decision in the filter, including one made under that hash, changes it: each further decision with `--review` needs a fresh review.
- **Must guard `--all` without an explicit hash against the image pairs in the last CLI review of that batch against approvals here.** `reviewed_pairs` in the local store keeps one digest per batch, computed as above with decisions omitted. A baseline review never replaces it. A batch with no such review can still be decided on directly.
- **Must refuse a mismatched review with `stale-decision` before writing anything.** An explicit hash takes precedence over the last local review.
- **Must work on a dirty tree**, so a user can approve work before committing it (`docs/specs/renders.md` → Approvals).
- **Must take the actor from `--actor`, or else `git config user.email`**, and fail if there's neither.
- **Must record each decision at the batch's commit**, and compare against what history has approved (`docs/specs/renders.md` → Approvals).

It prints `batchId`, `decision` (`approved` or `undone`), `actor`, `decided`, `skipped`, `undecided` (what still isn't approved), and `unmatchedPatterns`.

A first batch needs every image approved: `selfie approve <batch> --all`. That's all it needs, on any branch.

## Git

Source of truth: `cli/src/git.ts`; tests in `cli/test/git.test.ts`, on real Git repositories.

- **Must run Git only by argument arrays, never through a shell.**
- **Must ask Git for the full reachable history** for `ancestorsOf` and `commitGraph` (`docs/specs/renders.md` → Approvals). A complete walk in a shallow clone ends at its shallow boundary. A failed walk from a known commit fails with `git-failed`.
- **Must choose the default branch as the first of these that exists:** `origin/HEAD`'s target, `origin/main`, `origin/master`, local `main`, local `master`, and name it without its remote, as a batch names the branch it was on, so a clone's `origin/main` is `main`.

## ui

Source of truth: `cli/src/ui.ts`, and `selfie ui` in `cli/src/cli.ts`; tests in `cli/test/ui-*.test.ts`. `docs/specs/ui.md` owns what it serves.

- **Must print `{ url, port, batchId, storybookUrl }` once it is listening, then keep serving until a signal**, and exit 0. `batchId` is the batch it was asked to open, or null.
- **Must hand the signal to a render the page started, and wait for every request still being answered, that render's included, before closing the store.**
- **Must host the built Storybook the other commands would render, and the kept built Storybooks, on a free port of its own** (`docs/specs/ui.md` → Routes), whether or not there's a built Storybook yet.
- **Must take an optional batch**, and refuse a bad or unknown one with exit 2 before listening. With none, the page opens at every story (`docs/specs/ui.md` → Screens), in this project's environment, or `--native`'s.
- **Must ask the system for a free port unless given `--port`**, so two projects can both be served.
- **Never open a browser.** Whoever ran it decides what to do with the URL. [`selfie` alone](#selfie-alone) is the one that does.
- **Must take `--dev`, here and on [`selfie` alone](#selfie-alone)**, and refuse it with `usage` and exit 2 where there's no source, as in the published package, before running any build. What it serves: `docs/specs/ui.md` → Package.
- **Must load `selfie-ui` and Hono only in the commands that serve**, by a dynamic `import()`, so no other command pays for a web server. `cli/test/ui-*.test.ts` checks what `cli/src/cli.ts` loads.
- **Must fail with `ui-not-built` and exit 2 if the client isn't built**, saying what to run: `pnpm --filter selfie-ui build`. `pnpm install` builds it, through `prepare`.
- **Must take a decision's actor from `git config user.email`, or refuse with `no-actor`.** There's no `--actor` here, since a page has no way to be anyone else.

## selfie alone

Source of truth: `openEveryStory` in `cli/src/cli.ts`; tests in `cli/test/ui-*.test.ts`. `docs/specs/feedback.md` owns what happens to a note.

It's [`selfie ui`](#ui) with no batch, except as below.

- **Must run the config's `buildCommand` first, once, unless `--no-build`** ([Configuration](#configuration)).
- **Must serve anyway if there's no built Storybook after that**, saying so on stderr, since the page says what to do (`docs/specs/ui.md` → Screens). A build command that fails still fails with `build-failed` and exit 2.
- **Must open a browser at its URL if it's at a terminal, unless `--no-open`, and never for anything else**, such as an agent or a script (rationale).
- **Must say on stderr what address it's serving**, since a browser may not open.

## As a Dor Tool

Source of truth: `cli/src/tool-host.ts`, and `serveReview` in `cli/src/cli.ts`; tests in `cli/test/tool-host.test.ts` and `cli/test/ui-serving.test.ts`. The protocol is <https://dor.tools/protocol/>, through `@dor-tools/api`, and `dormouse.yml` declares this checkout's own Tool, from source.

A terminal that runs `selfie` or `selfie ui` as a Dor Tool gives it a `DOR_TOOL_KEY`, and shows its page in the same pane.

- **Must tell the terminal the review page's port and path once it is listening**, with one `serve` message under the run's key, since it also listens for the hosted Storybook. **Must write it to the controlling terminal, never stdout**, which stays one document.
- **Must take the key out of the environment before starting any process**, and never print it (rationale).
- **Must open no browser**, whatever the flags.
- Who may frame the hosted Storybook: `docs/specs/access.md` → Local review server.
- **Never announce `dehydrate`, `save`, or `state`** (rationale).

## Flakes

Source of truth: `cli/src/flakes.ts`, `cli/src/skills.ts`, `cli/skills/`; tests in `cli/test/flakes.test.ts`.

`selfie flakes [--times <n>] [--concurrency <n>]`, with `render`'s options for what to render.

- **Must record no batch and store nothing**, so it can't change a review.
- **Must give each run its own directory, `<project>/flakes/<uuid>/`, named by UUID**, so concurrent runs, from any worktree, can't touch each other's files (rationale). It keeps every render's images there, for looking at, and reports it as `directory`. **Must delete a run's directory if the run fails.** A later run deletes one over 24 hours old.
- **Must fail with `no-stories` and exit 2 when no story was selected, as `render` does, after the first render.** A pattern that matched nothing beside one that matched is only a warning.
- **Must take at least 2 renders, and 3 by default.**
- **Must say how each render is going on stderr, at most every 10 seconds,** in the words of `describeRenderProgress` (`docs/specs/ui.md` → Screens), so stdout stays one document.
- **Must exit 0 if nothing is reported, and 1 if anything is**, printing `{ schemaVersion, environment, renders, stories, flaky, warnings, directory }`, with `flaky` biggest pixel difference first, counting changed, moved, and spacing pixels, since what's biggest most often has one big cause.
- **Must report a story whose images differ, or that failed in any render, or with a `timeout`, `request`, or `play` error in any render, or with any other error in only some renders** (rationale).
- **Must name a `play` error in every render `play` in `kinds`, and one in only some `errors`**, so a steady failure isn't called a flake.
- **Must compare by pixels**, naming the most different pair and a picture of what differs. **Must call two images different whenever the differ finds a hunk between them**, even one it calls moved or spacing, since a review shows that story as changed.

`selfie skill` prints a guide for a coding agent, in the format of an agent skill, so it works for a project that only has the CLI. `selfie skill quickstart` sets Selfie up in a repository, with its Storybook addon (`docs/specs/storybook-addon.md`), and `selfie skill fix-flakes` is how to use the above. This repository links the same file from `.claude/skills/`.

- **Must keep a skill's text in `cli/skills/<name>/SKILL.md`, as the one copy.**
- **Must say only what's been seen to work:** a row in a skill's table comes from a real case (rationale).

## Configuration

Source of truth: `cli/src/config.ts`.

`selfie.config.json` at the Git top level is the only place a project configures Selfie. `selfie` alone, `render`, `review`, `flakes`, `ui`, `push`, and `pull` require it:

| Key | Meaning |
|---|---|
| `environment` | Overrides for `defineEnvironment`, including its `recipe` (`docs/specs/render.md` → Environment) |
| `initScript` | A file inside the Git top level, used as `render`'s `initScript` |
| `storybookDir` | Required. A directory inside the Git top level, the built Storybook to render |
| `buildCommand` | Required. How this project builds its Storybook, run from the Git top level |
| `settleMs` | How long to wait after the network, images, and fonts, before a screenshot. Default 100. Changing it renders again. Its range is in `docs/specs/render.md` → Render |
| `storyTimeoutMs` | The bound on one story, from opening its context to its screenshot. Default 60000. Its range is in `docs/specs/render.md` → Render |
| `hunkMergeDistance` | How close changed hunks group for showing, and crosscuts are offered as one on the review page, in CSS pixels, multiplied by the batch's scale. Default 12 |

- **Must refuse, with exit 2, a repository with no config, or one missing a required key**, and show what to write, and that `npx selfie.dev skill quickstart` is a guide for a coding agent (rationale).
- **Must refuse a config that's there but can't be read with `bad-config`, saying why, never `no-config`.**
- **May let `--native` win over its `runner`.**
- **Never take a flag or environment variable for anything about the project.** Those describe this machine or this one command, such as `--native`, `--story`, and `SELFIE_HOME`, or a server, as `--remote` does (`docs/specs/sync.md` → Commands) (rationale).
- **Must refuse an unknown key**, so a typo can't silently render the wrong environment.
- **Must refuse an `initScript` or `storybookDir` that is outside the Git top level or passes through an existing symlink.** A missing `storybookDir` remains valid.
- **Must refuse a `hunkMergeDistance` that isn't a non-negative number in every command that reads the config**, so `selfie render` can't record a batch no review can show.
- **Must run `buildCommand` only when a person asks: `selfie` alone, or `--build` on `render`, `review`, or `flakes`, and never from a page or by default**, printing it first, so a checkout can only run a command on someone who asked for its built Storybook (rationale).

## Untrusted input

Source of truth: `cli/src/paths.ts`.

Story IDs come from a project's built Storybook, and a manifest's paths from a directory its worker can write.

- **Must name a story's directory by `storyPathName`** (`docs/specs/render.md` → Manifest).
- **Must read a render's file only if it lies under the render directory and is a regular file, neither it nor any directory between them a symlink.**
- **Must refuse a batch ID that isn't a lowercase UUID before it reaches a path.**

## Package

Source of truth: `cli/scripts/npm-package.ts`, `cli/scripts/check-npm-package.sh`, `.github/workflows/npm-release.yml`, `cli/scripts/release-version.ts`, `CHANGELOG.md`.

- **Must publish as `selfie.dev`, with one command, `selfie`** (rationale), holding the CLI and the parts of `store/`, `render/`, and `ui/` it runs, and none of the Worker's.
- **Must start every command it gives someone to run with `npx selfie.dev`, never a bare `selfie`**: in what the CLI prints, its help, the review page, what Copy all gives an agent, and the skills, through `SELFIE` in `ui/src/shared/command.ts` where code writes one (rationale). Prose that only names a command, such as a spec's, may say `selfie review`.
- **Must tell anyone whose `npx` stops with `EBADDEVENGINES` to use `npx --force selfie.dev`**, in the README, the quickstart skill, and the quickstart prompt on the landing page, and never to change their `devEngines` (rationale). What code writes stays `npx selfie.dev`.
- **Must export only `./preset`, which makes the package a Storybook addon** (`docs/specs/storybook-addon.md`), and `./package.json`.
- **Must publish each source file as the JavaScript that stripping its types leaves, at the same path with `.js` for `.ts`**, an import of a workspace package becoming a relative path, so every path a file finds from its own location holds (rationale).
- **Must run published on Node 24.7.0 or later**, though the repository needs 26 (rationale).
- **Must install the packed package in an empty directory, and render a story with it on Node 24, on every push and before publishing**, with `cli/scripts/check-npm-package.sh`.
- **Must publish only through `npm-release.yml`, on a pushed `vX.Y.Z` tag of a commit on `main`, where X.Y.Z is `CHANGELOG.md`'s newest release**, every heading of which is `## [Unreleased]` or `## [X.Y.Z] - YYYY-MM-DD`, by npm's trusted publishing, so no npm token is kept anywhere. **Must only stage it there, for a maintainer to approve with 2FA**, which is all the trusted publisher allows (rationale). Only an admin can push such a tag, by the `Tag operations` ruleset (`OPERATIONS.md` → Releasing).

## Future

### Hunks

- Decisions on them (`docs/specs/renders.md` → Future).
- Content that moved inside something with a fill of its own, such as text in an input in a modal, still ghosts: the input's borders keep its rows from being flat, and its fill isn't the image's background, so no block of the text comes out identical. A scrolled pane does too, since what's cut off at its edge differs.
- With no row unique to anchor on and two different heights, the 9-slice stops, so a page of identical rows whose height changed is one hunk, however far apart its changes are. Its moves and spacing are still told apart inside it, but they can't be selected or decided on separately.
- Pixels alone can't tell that a button's four rounded corners are one thing. The renderer could record each element's box, so hunks snap to them, at the cost of tying the differ to the browser.

### A render that does change

[Recording only if necessary](#recording-only-if-necessary) is all or nothing, so one changed file renders every story, and the time around a render is unchanged:

- A cache from PNG bytes to image hash, since decoding and hashing unchanged images is most of a review's non-render time.
- Reusing only the stories a change can reach.

### Rows copied by a reused batch

A reused batch at a new commit writes every row again, about 450 to 670 MB of `store.db` a year at 50 hits a day on 541 stories (rationale). Two ways to fix it, neither built: a reused batch could hold no rows and read through `reused_from_batch`, which every query on a batch's rows would have to learn (`docs/specs/renders.md` → Storing only what changed is the same idea); or a review could delete the rows of an earlier reused batch at the same SHA and environment that nothing decided from, which needs `docs/specs/renders.md` → Open questions' retention rule first.

### Open questions

- **External build provenance.** A first observation, a replaced output, ignored inputs, and filesystems with coarse timestamps can hide a stale build. [Checking the build](#checking-the-build) cannot establish which inputs an external builder used.
- **Two Storybooks in one repository.** They share a slug and an environment, so their story IDs share names, and neither can render without the other reading as removed.
