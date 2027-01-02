# System

> Status: partly built — rendering environments are built in `docs/specs/render.md`, local approvals in `docs/specs/renders.md`, the local CLI in `docs/specs/cli.md`, the local review UI in `docs/specs/ui.md`, and a Worker for a few projects in `docs/specs/cloud.md`; everything under `## Future` is design.
>
> - See `docs/specs/glossary.md` for vocabulary.
> - Owns the staged build order and the behavior spanning the local app and the cloud. Image storage belongs to `docs/specs/store.md`.

## Rendering environments

Source of truth: `render/src/environment.ts`, `render/src/render.ts`. `docs/specs/render.md` owns how the package does this.

- **Must make the rendering environment configurable, and record it with every render.** An environment is what decides the pixels apart from the project's own input: the container image digest or other runner, its CPU architecture, the browser and its flags, the viewport and scale, and the fixed render recipe. Project input, such as story code, a viewport a story declares, a settle time, or an init script, is not part of it (`docs/specs/render.md` → Environment).
- **Must default to one pinned Linux arm64 container image**, the only setup measured to match across machines (rationale).
- **Must make the environment part of a render's name, and compare images only between environments of one kind** (`docs/specs/renders.md` → Environment kinds). `docs/specs/renders.md` → Render names owns the name, and a batch records its environment.
- **Must let a project freeze its own timers**, since browser options alone don't stop a blinking cursor (rationale).

## Approvals

Source of truth: `store/src/core/render-batches.ts`. `docs/specs/renders.md` → Decisions owns how they are recorded.

- **Must not make a user re-approve a render change at a new Git SHA in the same store.** `docs/specs/renders.md` → Approvals owns what history reaches.

- **Must not make a user re-approve at push a render change they already approved locally.** A user can approve changes on an unpushed PR, and those approvals carry through the push, since `docs/specs/sync.md` moves decisions with the commit each counts from.

## Local CLI

Source of truth: `cli/src/`. `docs/specs/cli.md` owns how it works.

- **Must let an agent use the loop without a UI:** `selfie review` records renders locally and outputs JSON with image paths, and `selfie approve` and `unapprove` act on the batch it names. Its exit codes tell an agent whether anything blocks. The same logic is a library, for the review UI.
- **Must keep local data under `~/.config/selfie/<git-origin-slugified>/`.**

## Local review

Source of truth: `ui/src/`, `cli/src/ui.ts`. `docs/specs/ui.md` owns how it works, and `docs/specs/access.md` → Local review server who may reach it.

- **Must let a person review a batch in a browser, on their own machine:** `selfie ui` serves a Hono app using GitHub Primer, with approving, undoing an approval, and rejecting, which says what's wrong for an agent.
- **Must keep what's specific to a platform behind one seam**, so [`cloud-deploy`](#build-order) can serve the same routes and screens from a Worker.
- **Never render from the UI.** A person runs `selfie review` and looks at what it recorded.

## Diffs and grouping

A map of what happens to a pair of images, a render's and what it's compared with, between the store and a screen. Each step's rules belong to the spec it names.

Source of truth: `diffImages` in `ui/src/shared/differ/diff.ts`, `paintDiff` in `ui/src/shared/diff-image.ts`, `recordOf` and `readRecord` in `ui/src/shared/derived.ts`, `diffToPng` and `keptRecord` in `cli/src/diff.ts`, `DerivedBlobs` in `store/src/core/derived-blobs.ts`, `groupHunks` in `ui/src/shared/hunks.ts`, `ui/src/shared/crosscuts.ts`, `ui/src/client/crosscuts.ts`, `ui/src/client/records.ts`, `ui/src/client/differ.ts` and `ui/src/client/differ.worker.ts`.

### A pair's diff

Nothing is diffed when a story renders. One differ, `diffImages`, runs in Node, each time a command needs a pair, and in a browser's Web Worker, to make a record a page can't read and to line a story's images up, and makes two things from the two images alone. `diffToPng` wraps it to paint the mask with `paintDiff` and encode the image as a PNG, for `selfie diff`. `selfie flakes` paints only its worst pair, and nothing else paints one. The Web Worker lights the mask's pixels instead (`docs/specs/ui.md` → Screens):

- A `PixelDiff`: both sizes, each hunk's boxes, kind, and counts, and the totals (`docs/specs/cli.md` → The document). It doesn't say which pixels changed.
- A mask: a byte per pixel of the current image, saying whether it changed, moved, or is spacing (`docs/specs/cli.md` → Review). Only this says which pixels changed, which rows are spacing, and where something moved away from. `paintDiff` draws it as a diff image: the current image faded, with each changed, moved, or spacing pixel painted in its kind's color.

### A pair's record

A record is what the differ makes of a pair, without the mask: `{ differ: 1, diff, keys }`, its `PixelDiff` and each hunk's key from `hunkKeysOf`, or null for a hunk that can't be redrawn alone. The two images are its only source of truth, and a record is a cache of them.

- **Must make a record with `recordOf` and read one with `readRecord`, in `ui/src/shared/derived.ts`, everywhere**, so Node and a browser share one definition. It's checked with no Node or DOM types, as the differ is.
- **Must keep a record as the text `recordText` makes, as a derived blob under the tag `DIFF_TAG`, `diff-1`, by both hashes** (`docs/specs/store.md` → Derived blobs).
- **Must change the tag whenever the same pair could give a different record**, from the differ, the keys, or the record's shape, so a reader never takes one that's stale.
- **Must use only records the browser computed from hash-checked images for hosted crosscuts**, including the hunks left after accepting one. **Must prefer that record to any uploaded preview for the same pair**, even if the preview arrives later.
- **Must take a record that `readRecord` can't make sense of as not held**, and work it out from the images, since a server never checks what it keeps (rationale).
- **Never keep the mask.** Whoever needs it runs the differ on the images it's showing.
- **Must make a record from its two images alone**, never from a batch, a story, a decision, or a project's settings, and **must let any page work out any pair's record**, so a pair nobody diffed before costs only time. Reserved: [Any two checkpoints](#any-two-checkpoints) compares pairs no command ever made.

Three commands and a page diff for a reader, each for a different one, and each keeps what it made somewhere else. Each is one row, read left to right. `selfie flakes` diffs too, apart from these, and is only in the table. A record goes where a dotted arrow says. Every page reads records, through `POST /api/derived/read`, and works out in its Web Worker whatever it can't read (`docs/specs/ui.md` → Screens, A pair's record).

```mermaid
flowchart LR
  images[("Local store: images")]

  records[("Local store: records")]

  subgraph review["selfie review"]
    reviewDiff["Diffs each changed pair with no record"]
  end
  subgraph diffCommand["selfie diff"]
    diffDiff["Diffs one changed pair when asked"]
    diffPng[("Batch directory: that story's diff.png")]
  end
  subgraph push["selfie push"]
    pushDiff["Diffs each pair the Worker lacks"]
    r2[("R2: records, as sent")]
  end
  subgraph page["A page"]
    pageRecord["Works out each record it can't read, in a Web Worker"]
    pageDiff["Diffs the pair on screen, in that Web Worker"]
    held[("Memory: records, and how the last 200 pairs line up")]
  end

  images --> reviewDiff --> reviewed(["Agent, by its JSON"])
  images --> diffDiff --> diffPng --> agent(["Agent, by path"])
  images --> pushDiff --> r2
  images --> pageRecord --> held
  images --> pageDiff --> held --> shown(["Its stats, hunks, crosscuts, and diff layer"])
  reviewDiff -. "record" .-> records
  records -. "held, not worked out again" .-> reviewDiff
  records -. "held, for its PixelDiff" .-> diffDiff
  diffDiff -. "record" .-> records
  records -. "held, not worked out again" .-> pushDiff
  pushDiff -. "record" .-> records
  records -. "read, on someone's own machine" .-> held
  r2 -. "read, in the cloud" .-> held
  pageRecord -. "record, from a local page only" .-> records
```

| Who diffs | Which pairs | Where both are kept | Until | Read by |
|---|---|---|---|---|
| `selfie review` (`docs/specs/cli.md` → Review) | Each changed pair it exports whose record the local store doesn't hold | Each pair's record in the local store, which it takes, without diffing, once it's there | Nothing removes one | An agent, by its JSON. A record, by `selfie diff`, `selfie push`, and a local page |
| `selfie diff` (`docs/specs/cli.md` → selfie diff) | The one changed pair an agent names, by batch and story, always, for the mask | The diff image, as `diff.png` beside that story's exported images. The record, as `selfie review` keeps it, whose `PixelDiff` it reports once it's there | Its batch directory is pruned. A record stays | An agent, by the path in its JSON |
| `selfie push` (`docs/specs/sync.md` → Routes) | Each one the Worker says it has no record for: a batch's own, and those of what's approved and changed since its base, fetching an image it doesn't hold | A record it works out, in the local store, as `selfie review` does. The Worker keeps the record in R2 under the project, at `derived/<current>/<golden>/diff-1`, as sent, with nothing in it checked | Nothing removes one | A cloud page |
| A page (`docs/specs/ui.md` → Screens) | Each changed pair whose record it can't read, and every pair checked for hosted crosscuts. To line a story's images up and light what differs, the pair on screen, and the next story's. All from the images the page shows, checked against their hashes | Each record, in memory, and a local page's on `selfie ui`'s server, which keeps it in the local store as `selfie review` does. How a pair lines up, in memory, for the last 200, and its mask for the last 2 | The tab closes. A record kept locally stays | Its list's pixel stats, a story's stats and hunks, crosscuts, and both views of its images. A record kept locally, by any local page after it, and by `selfie push` |
| `selfie flakes` (`docs/specs/cli.md` → Flakes) | Each of a story's distinct renders against its first, from the files it rendered, and never the store | The worst one's diff image, in the run's own `<project>/flakes/<uuid>/diffs/` | A later run, once it's 24 hours old | An agent, by path |

- Neither `selfie render` nor the Worker diffs, and the Worker can't decode an image (`docs/specs/cloud.md` → Without Git or a decoder). A cloud page works out what nobody pushed a record for, as any page does, and keeps it only for the tab.
- `selfie ui`'s server and the Worker only serve the records they hold, and never work one out, and neither diffs a pair (`docs/specs/ui.md` → Routes).

### Grouping

Two things group, and neither changes a diff or what a decision is on:

```mermaid
flowchart LR
  diff["PixelDiff of a pair"]
  record["Record of a pair: PixelDiff and hunk keys"]
  both["Both images, decoded on a canvas"]

  subgraph hunkGroups["Hunk groups: Node and browser"]
    near["groupHunks: within hunkMergeDistance"]
  end
  subgraph crosscuts["Crosscuts: exact in Node and browser"]
    same["Same size and pixels in 2 or more stories"]
    fit["Stragglers within a level join"]
    bundle["Those that go together, within hunkMergeDistance, are one"]
  end

  diff --> near
  record --> near
  near --> json(["JSON of selfie review: hunkGroups"])
  near --> story(["Story page: hunk list and outlines"])
  record --> same --> fit --> bundle --> offered(["Batch page: repeated changes"])
  same --> compact(["selfie review --compact"])
  both --> fit
```

| Grouping | Where it runs | From | Kept |
|---|---|---|---|
| Exact crosscuts in `selfie review --compact` (`docs/specs/cli.md` → Compact review) | Node | A pair's diff record | Only in the output |
| Hunk groups: a pair's hunks within `hunkMergeDistance` of each other (`docs/specs/cli.md` → Review) | Node, for `hunkGroups` in `selfie review`'s JSON. A browser, for a story's page | A pair's `PixelDiff` alone, a browser's from its record. The distance is the project's, or 12 in the cloud (`docs/specs/cloud.md` → Future), times the batch's scale | Nowhere |
| Crosscuts: one change repeated across stories (`docs/specs/ui.md` → Screens, Repeated changes) | A browser, on a batch's page, for someone who may decide | Every changed pair's record, with each hunk's key, read together locally or worked out in the Web Worker. Then the images of each straggler and of each crosscut it could join, decoded on the page, to fit it within a level. Then the distance hunk groups take, to offer those that go together as one | What's found, in memory, for the tab. What's accepted, in `localStorage`, by batch |

- What a key fits is worked out only in a browser, and kept nowhere.
- Accepting a crosscut redraws a story's golden in the browser, from both images, with the hunks left explained again in the Web Worker against it, which gives how the two line up and their `PixelDiff` (`docs/specs/ui.md` → Screens, Repeated changes).

## Cloud data

Source of truth: `ui/wrangler.toml`, `ui/src/worker/`.

| Data | Lives in |
|---|---|
| Sign-in's users, their GitHub accounts, and sessions, through pgstencil and an uncached Hyperdrive | Neon Postgres |
| Which projects are hosted, but for those the Worker's code or its secret lists | Neon Postgres |
| A project's render metadata | That project's own D1 database, or its Durable Object if it's registered, whose nightly copies are in Backblaze B2 |
| Image bytes, and built Storybooks' files | R2 |

- **Never put render metadata in Neon or account data in a project's D1.**

## Future

### Any two checkpoints

Comparing any two batches, as `docs/plans/diffs.md` step 7 says: one route, batch A's rows against batch B's, which `RenderBatches.compareWithBatch` already answers, and a page that reads or works out their records as every page does. Not scheduled. It's kept as a test of the design: a change that would make it need more than that route and page is one to rethink.

### Composite hunks

Three merges join changes now. The differ cuts a pair only at an identical span of 12 rows or columns (`MIN_GAP`), so changes closer than that are one hunk, and nothing keeps its pieces. A hunk group joins hunks for showing, and keeps them. So a logo change 8 pixels from something else in one story is a hunk no other story shares, and is in no crosscut. And crosscuts near each other in all the same stories are offered as one (`docs/specs/ui.md` → Screens, Repeated changes), which joins hunks the differ cut, and can't cut one it didn't.

A composite hunk would be the one merge: the differ cuts down to raw hunks, and joins those near each other into a composite that keeps its pieces. A crosscut would be agnostic to which it holds, a raw hunk or a composite: a composite that's in no crosscut could be broken back into its pieces wherever one of them is. It changes the record, so it takes a new tag. Not scheduled.

### Environment selection

An agent skill could help a project test its own setup and find an environment that works for it.

### Build order

**Scope: store** — `docs/specs/store.md`.

**Scope: cloud-deploy** — The same Hono app ([Local review](#local-review)) deployed at `app.selfie.dev`, with per-project D1 and R2, is built for a few repositories, public or private (`docs/specs/cloud.md`). People sign in through GitHub, with accounts in Neon through pgstencil and Hyperdrive ([Cloud data](#cloud-data)). What's left is more people, which waits for `github-access`.

**Scope: github-access** — Sign-in through GitHub, and access checks from what GitHub reports, are built (`docs/specs/access.md` → Who can do what). What's left is in its Future, before the service holds anyone else's images.

**Hosting anyone's repository** — in this order, and nobody else's project is hosted until all of it is built, though the operator's own may be added as anyone's will be: the rest of `project-registry`, and `recovery` (`docs/specs/cloud.md`) before any project moves, `github-access` with its CI uploads, and `onboarding`. What's left of `project-deletion` comes after the first of other people's projects are hosted. A project's limits, and deleting one, are built (`docs/specs/cloud.md` → Limits, Deleting a project).

**Scope: trust** — The cloud accepts local results without re-rendering.

**Scope: change-grouping** — Muse Spark reads before/after renders with the code diff and the stated intent, groups changed renders by the code change that caused them, and flags changes nobody asked for, for batch approval or rejection. Is not ordered against `sync` or `trust`.

**Scope: customer-subdomains** — Possible future offer: a subdomain per customer.

**Scope: remote-notes** is defined in `docs/specs/feedback.md` → Future.
