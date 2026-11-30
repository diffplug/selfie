# System

> Status: partly built — rendering environments are built in `docs/specs/render.md`, local approvals in `docs/specs/renders.md`, the local CLI in `docs/specs/cli.md`, the local review UI in `docs/specs/ui.md`, and a Worker for one writer's public projects in `docs/specs/cloud.md`; everything under `## Future` is design.
>
> - See `docs/specs/glossary.md` for vocabulary.
> - Owns the staged build order and the behavior spanning the local app and the cloud. Image storage belongs to `docs/specs/store.md`.

## Rendering environments

Source of truth: `render/src/environment.ts`, `render/src/render.ts`. `docs/specs/render.md` owns how the package does this.

- **Must make the rendering environment configurable, and record it with every render.** An environment is what decides the pixels apart from the project's own input: the container image digest or other runner, its CPU architecture, the browser and its flags, the viewport and scale, and the fixed render recipe. Project input, such as story code, a viewport a story declares, a settle time, or an init script, is not part of it (`docs/specs/render.md` → Environment).
- **Must default to one pinned Linux arm64 container image**, the only setup measured to match across machines (rationale).
- **Must make the environment part of a render's name**, so images from different environments are never compared, and changing the environment starts over rather than reporting every story as changed. `docs/specs/renders.md` → Render names owns how, and a batch records its environment.
- **Must let a project freeze its own timers**, since browser options alone don't stop a blinking cursor (rationale).

## Approvals

Source of truth: `store/src/core/render-batches.ts`. `docs/specs/renders.md` → Decisions owns how they are recorded.

- **Must not make a user re-approve a render change at a new Git SHA in the same store.** `docs/specs/renders.md` → Approvals owns what history reaches.

- **Must not make a user re-approve at push a render change they already approved locally.** A user can approve changes on an unpushed PR, and those approvals carry through the push, since `docs/specs/sync.md` moves decisions with the commit each counts from.

## Local CLI

Source of truth: `cli/src/`. `docs/specs/cli.md` owns how it works.

- **Must let an agent use the loop without a UI:** `selfie review` records renders locally and outputs JSON with image paths, and `selfie approve` and `reject` act on the batch it names. Its exit codes tell an agent whether anything blocks. The same logic is a library, for the review UI.
- **Must keep local data under `~/.config/selfie/<git-origin-slugified>/`.**

## Local review

Source of truth: `ui/src/`, `cli/src/ui.ts`. `docs/specs/ui.md` owns how it works, and `docs/specs/access.md` → Local review server who may reach it.

- **Must let a person review a batch in a browser, on their own machine:** `selfie ui` serves a Hono app using GitHub Primer, with approve and reject.
- **Must keep what's specific to a platform behind one seam**, so [`cloud-deploy`](#build-order) can serve the same routes and screens from a Worker.
- **Never render from the UI.** A person runs `selfie review` and looks at what it recorded.

## Diffs and grouping

A map of what happens to a pair of images, a render's and what it's compared with, between the store and a screen. Each step's rules belong to the spec it names.

Source of truth: `diffImages` in `ui/src/shared/differ/diff.ts`, `paintDiff` in `ui/src/shared/diff-image.ts`, `recordOf` and `readRecord` in `ui/src/shared/derived.ts`, `diffToPng` and `keptRecord` in `cli/src/diff.ts`, `StoredDiffs` in `store/src/core/stored-diffs.ts`, `groupHunks` in `ui/src/shared/hunks.ts`, `ui/src/shared/deltas.ts`, `ui/src/client/deltas.ts`, `ui/src/client/differ.ts` and `ui/src/client/differ.worker.ts`.

### A pair's diff

Nothing is diffed when a story renders. One differ, `diffImages`, runs in Node, each time a command needs a pair, and in a browser's Web Worker, to draw a story's diff image, and makes two things from the two images alone. `diffToPng` wraps it to paint the mask with `paintDiff` and encode the image as a PNG, for `selfie diff`, `selfie ui`'s server, and `selfie push`. `selfie flakes` paints only its worst pair, the Web Worker paints the mask the same way, and `selfie review` paints nothing:

- A `PixelDiff`: both sizes, each hunk's boxes, kind, and counts, and the totals (`docs/specs/cli.md` → The document). It doesn't say which pixels changed.
- A mask: a byte per pixel of the current image, saying whether it changed, moved, or is spacing (`docs/specs/cli.md` → Review). Only this says which pixels changed, which rows are spacing, and where something moved away from. `paintDiff` draws it as a diff image: the current image faded, with each changed, moved, or spacing pixel painted in its kind's color.

### A pair's record

A record is what the differ makes of a pair, without the mask: `{ differ: 1, diff, keys }`, its `PixelDiff` and each hunk's delta key from `hunkKeysOf`, or null for a hunk that can't be redrawn alone. The two images are its only source of truth, and a record is a cache of them.

- **Must make a record with `recordOf` and read one with `readRecord`, in `ui/src/shared/derived.ts`, everywhere**, so Node and a browser share one definition. It's checked with no Node or DOM types, as the differ is.
- **Must keep a record as the text `recordText` makes, as a derived blob under the tag `DIFF_TAG`, `diff-1`, by both hashes** (`docs/specs/store.md` → Derived blobs).
- **Must change the tag whenever the same pair could give a different record**, from the differ, the keys, or the record's shape, so a reader never takes one that's stale.
- **Must take a record that `readRecord` can't make sense of as not held**, and work it out from the images, since a server never checks what it keeps (rationale).
- **Never keep the mask.** Whoever needs it runs the differ on the images it's showing.

Four commands and a story's page diff for a reader, each for a different one, and each keeps what it made somewhere else. Each is one row, read left to right. `selfie flakes` diffs too, apart from these, and is only in the table. A record goes where a dotted arrow says, and nothing reads one yet but `selfie review`, `selfie diff`, `selfie push`, and `POST /api/derived/read`, which no page calls yet ([Diffs in a browser](#diffs-in-a-browser)).

```mermaid
flowchart LR
  images[("Local store: images")]

  records[("Local store: records")]

  subgraph review["selfie review"]
    reviewDiff["Diffs each changed pair with no record"]
    exported[("Batch directory: review.json")]
  end
  subgraph diffCommand["selfie diff"]
    diffDiff["Diffs one changed pair when asked"]
    diffPng[("Batch directory: that story's diff.png")]
  end
  subgraph ui["selfie ui"]
    uiDiff["Diffs a pair when a page asks"]
    recent[("Memory: last 32 pairs")]
  end
  subgraph push["selfie push"]
    pushDiff["Diffs each pair the Worker lacks"]
    r2[("R2: PixelDiff, diff image, and record, as sent")]
  end
  subgraph page["A story's page"]
    pageDiff["Diffs the pair on screen, in a Web Worker"]
    painted[("Memory: last 16 diff images")]
  end

  images --> reviewDiff --> exported
  images --> diffDiff --> diffPng --> agent(["Agent, by path"])
  images --> uiDiff --> recent --> local(["Browser, local pages"])
  images --> pushDiff --> r2 --> hosted(["Browser, cloud pages"])
  images --> pageDiff --> painted --> layer(["Its diff layer"])
  exported -. "pixel stats, by story" .-> local
  reviewDiff -. "record" .-> records
  records -. "held, not worked out again" .-> reviewDiff
  records -. "held, for its PixelDiff" .-> diffDiff
  diffDiff -. "record" .-> records
  records -. "held, not worked out again" .-> pushDiff
  pushDiff -. "record" .-> records
```

| Who diffs | Which pairs | Where both are kept | Until | Read by |
|---|---|---|---|---|
| `selfie review` (`docs/specs/cli.md` → Review) | Each changed pair it exports whose record the local store doesn't hold | Each `PixelDiff` in `review.json`, by story. A `--baseline` review writes no `review.json`. Each pair's record in the local store, which it takes, without diffing, once it's there | Its batch directory is pruned, which keeps the newest 20. A record stays | An agent, by its JSON. `selfie ui`, for pixel stats. A record, by `selfie diff`, `selfie push`, and `selfie ui`'s `POST /api/derived/read` |
| `selfie diff` (`docs/specs/cli.md` → selfie diff) | The one changed pair an agent names, by batch and story, always, for the mask | The diff image, as `diff.png` beside that story's exported images. The record, as `selfie review` keeps it, whose `PixelDiff` it reports once it's there | Its batch directory is pruned. A record stays | An agent, by the path in its JSON |
| `selfie ui` server (`docs/specs/ui.md` → Routes) | One, when a page asks for either, by both hashes | In memory, for the last 32 pairs | It exits | A local story's page, for its `PixelDiff`, and a local batch's page looking for deltas. No page asks for its diff image |
| `selfie push` (`docs/specs/sync.md` → Routes) | Each one the Worker says it has no diff or no record for: a batch's own, and those of what's approved and changed since its base, fetching an image it doesn't hold | A record it works out, in the local store, as `selfie review` does. The Worker keeps the diff image, then the `PixelDiff`, in R2 under the project, at `diffs/<current>/<golden>.png` and `.json`, and the record at `derived/<current>/<golden>/diff-1`, as sent, with nothing in any checked | Nothing removes one | A cloud story's page and batch page, by the same routes as locally, which ask for no diff image. A record, by `POST /api/derived/read` |
| A story's page (`docs/specs/ui.md` → Screens) | The pair on screen, once it has that pair's `PixelDiff`, and the next story's, from the images the page shows, checked against their hashes | Only the diff image, in memory, for the last 16 pairs. Its `PixelDiff` is still the one it fetched | The tab closes | Its diff layer |
| `selfie flakes` (`docs/specs/cli.md` → Flakes) | Each of a story's distinct renders against its first, from the files it rendered, and never the store | The worst one's diff image, in `<project>/flakes/diffs/` | It next runs | An agent, by path |

- Neither `selfie render` nor the Worker diffs. The Worker can't decode an image (`docs/specs/cloud.md` → Without Git or a decoder), and a page draws a diff image only for a pair it has a `PixelDiff` for, so a cloud pair nobody pushed a diff for shows its images with no highlight.
- A list's pixel stats, and its filter for what's only moved and spacing, come from `review.json` alone (`docs/specs/ui.md` → Scale). The Worker has none, so a cloud list has neither.
- A story's page uses its row's stats from `review.json` if there are any, and otherwise asks for the pair's by both hashes. Looking for deltas always asks by both hashes.
- `selfie ui`'s server and the Worker only serve the records they hold, and never work one out (`docs/specs/ui.md` → Routes).

### Grouping

Two things group, and neither changes a diff or what a decision is on:

```mermaid
flowchart LR
  diff["PixelDiff of a pair"]
  both["Both images, decoded on a canvas"]

  subgraph hunkGroups["Hunk groups: Node and browser"]
    near["groupHunks: within hunkMergeDistance"]
  end
  subgraph deltas["Deltas: browser only"]
    keys["Hash the pixels of each hunk"]
    same["Same size and pixels in 3 or more stories"]
    fit["Stragglers within a level join"]
  end

  diff --> near
  near --> json(["JSON of selfie review: hunkGroups"])
  near --> story(["Story page: hunk list and outlines"])
  diff --> keys
  both --> keys
  keys --> same --> fit --> offered(["Batch page: repeated changes"])
  both --> fit
```

| Grouping | Where it runs | From | Kept |
|---|---|---|---|
| Hunk groups: a pair's hunks within `hunkMergeDistance` of each other (`docs/specs/cli.md` → Review) | Node, for `hunkGroups` in `selfie review`'s JSON. A browser, for a story's page | A pair's `PixelDiff` alone. The distance is the project's, or 12 in the cloud (`docs/specs/cloud.md` → Future), times the batch's scale | Nowhere |
| Deltas: one change repeated across stories (`docs/specs/ui.md` → Screens, Repeated changes) | A browser, on a batch's page, for someone who may decide | Every changed pair's `PixelDiff`, one request each. Then both images of each pair with a hunk of a size 3 stories share, to hash the pixels of each of its hunks that can be redrawn alone, as a canvas reads them back. Then the images of each straggler and of each delta it could join, decoded again, to fit it within a level | What's found, in memory, for the tab. What's accepted, in `localStorage`, by batch |

- A hunk's key is in its pair's record, but no page reads records yet, so each browser works its keys out again, for every tab. What a key fits is worked out only in a browser, and kept nowhere.
- Accepting a delta redraws a story's golden and diff image in the browser, from both images, with the diff image drawn again in the Web Worker with what's accepted as unchanged, and its `PixelDiff` from the hunks left (`docs/specs/ui.md` → Screens, Repeated changes).

## Future

### Diffs in a browser

`docs/plans/diffs.md` is the plan: a page reads a batch's records in one request, and works out in its Web Worker, with the same differ, any it can't get, until no diff image is made or kept.

### Environment selection

An agent skill could help a project test its own setup and find an environment that works for it.

### Opaque images only

Selfie is for fully opaque images, and transparency is never allowed: `docs/specs/store.md` → Image identity owns the rule, and `docs/specs/store.md` → Image decoding what happens to an image with alpha.

### Cloud data

| Data | Lives in |
|---|---|
| Sign-in's users, their GitHub accounts, and sessions, through pgstencil and an uncached Hyperdrive; reserved for `github-access`, app installations and which D1 database belongs to each project | Neon Postgres |
| A project's render metadata | That project's own D1 database |
| Image bytes, and built Storybooks' files | R2 |

- **Never put render metadata in Neon or account data in a project's D1.**

### Build order

**Scope: store** — `docs/specs/store.md`.

**Scope: cloud-deploy** — The same Hono app ([Local review](#local-review)) deployed at `app.selfie.dev`, with per-project D1 and R2, is built for a few public repositories and one writer (`docs/specs/cloud.md`). Its one writer signs in through GitHub, with accounts in Neon through pgstencil and Hyperdrive ([Cloud data](#cloud-data)). What's left is private repositories, which wait for `github-access`.

**Scope: github-access** — Sign-in through GitHub for anyone with access, rather than one writer, and access checks from what GitHub reports (`docs/specs/access.md` → Future), before the service holds anyone else's images.

**Scope: trust** — The cloud accepts local results without re-rendering.

**Scope: change-grouping** — Muse Spark reads before/after renders with the code diff and the stated intent, groups changed renders by the code change that caused them, and flags changes nobody asked for, for batch approval or rejection. Is not ordered against `sync` or `trust`.

**Scope: platforms-upgrade** — Possible future: reach each project's existing D1 through Workers for Platforms bindings instead of the REST API, when the shared API rate limit constrains the service. Requires no data migration.

**Scope: customer-subdomains** — Possible future offer: a subdomain per customer. Independent of `platforms-upgrade`.

**Scope: remote-notes** is defined in `docs/specs/feedback.md` → Future.
