# Plan: diffs without diff images

> A plan, not a spec. Steps 0 to 6 are done, and step 7 is for later. How it works now is `docs/specs/system.md` → Diffs and grouping.

## What was wrong

- **Diff images.** A PNG per pair, in batch directories, in the `selfie ui` server's memory, and in R2. A page can't restyle one, and must fetch and repaint it to take an accepted crosscut out.
- **Only Node can diff.** A cloud page highlights only the pairs someone pushed, so a later approval, which changes what a story is compared with, leaves it with none.
- **`review.json` is by story, not by pair**, and is a list's only source of pixel stats, so the cloud has none.
- **Looking for crosscuts costs a request per diff and two images per pair, in every tab.** On PR #108 that was 143 diffs and 286 images. Each signed-in request asked the auth adapter who it was, its rate limit refused some, and about 34 stories were dropped without a word.
- **What's in R2 has no version**, so a differ change leaves stale `PixelDiff`s that still count as held.

## Target

**The two images are the only source of truth.** Everything else is a cache of what one differ makes of them, and whoever finds it missing computes it, in a browser if need be.

| | Node (CLI) | Worker | Browser |
|---|---|---|---|
| Decodes | `sharp`, as now | Never | A canvas, checked against the image's hash |
| Differ: hunks, kinds, hunk keys, a mask of which pixels | Yes | Never. It has no pixels | The same TypeScript, in a Web Worker |
| Paints a highlight from the mask | Only when asked: `selfie diff`, `selfie flakes` | Never | On a canvas |
| Groups | `hunkGroups` | Never | Hunk groups and crosscuts |
| Keeps records | The local store's blobs | R2, unread | Memory |

```mermaid
flowchart LR
  images[("Images, by hash")]

  subgraph cli["Node: selfie review, selfie push"]
    nodeDiffer["Portable differ"]
  end
  subgraph caches["Caches: by both hashes and a tag, never parsed"]
    localBlobs[("Local store blobs")]
    r2[("R2")]
  end
  subgraph browser["Browser"]
    ask["Ask for many records at once"]
    webWorker["Same differ, in a Web Worker"]
    pages["Pages: stats, hunks, crosscuts, highlight"]
  end

  images --> nodeDiffer
  nodeDiffer -- "records" --> localBlobs
  nodeDiffer -- "records the cloud lacks" --> r2
  nodeDiffer -- "pixelDiff and hunkGroups" --> agent(["Agent: JSON of selfie review"])
  localBlobs --> ask
  r2 --> ask
  ask -- "held" --> pages
  ask -- "missing" --> webWorker
  images --> webWorker --> pages
```

**The record** is what the differ makes of a pair, without the mask: `{ differ: 1, diff: PixelDiff, keys }`. `keys` has each hunk's key, the SHA-256 of each side's RGB bytes, or null for a hunk that can't be redrawn alone. With keys in the record, looking for crosscuts needs no image but a straggler's.

**Storage and wire.** A blob at `derived/<current>/<golden>/<tag>`, in the local store's blobs and under the project in R2. The tag is `diff-1`: a name, and a version that changes whenever the same pair could give a different record. A server checks the hashes, the tag's shape, a size limit, and access, and never parses the body. A reader asks only for tags it knows, and computes whatever is missing or unreadable. Old tags can be deleted by prefix at any time.

| Route | Does |
|---|---|
| `PUT /derived/:current/:golden/:tag`, beside sync's others | Keeps the body as sent |
| `GET /batches/:id/derived/needed?tag=` | The pairs a batch's pages will ask for that have none, as `diffs/needed` finds them today |
| `POST /api/derived/read` with `{ tag, pairs }` | Every one held, as the text it was sent as, in one answer |

**The mask** is a byte per pixel of the current image: unchanged, changed, moved, or spacing. It's never stored. A browser gets it by running the differ on the images it's showing, so a highlight always comes from those images and never from an upload, and a page can hide a kind or change a color.

**Any two checkpoints** then needs one route: batch A's rows against batch B's, which `RenderBatches.compareWithBatch` already answers. The same hash is unchanged. For the rest the page asks for records, gets none, and computes them, saying how far along it is.

## Three questions

**Do browser and Node keys match for partly transparent pixels?** There are none: `docs/specs/store.md` → Image identity makes every image opaque 8-bit RGB, and Image decoding refuses any alpha but 255. Two gaps are real. Today's browser key hashes RGBA bytes, which Node never has, so the key becomes RGB. And a canvas can disagree with `sharp`: on a WebP whose alpha bit was cleared by hand (`docs/specs/store.rationale.md` → Image decoding), or when a browser's privacy setting adds noise. One check closes both: the browser hashes the RGB it decoded as the store does, and uses it only if that's the image's hash.

**Could one decoder run in all three places?** As code, yes: a PNG decoder in TypeScript, which the store once had, and libwebp as wasm, which decoded real images correctly in `workerd` (`docs/specs/sync.rationale.md` → What a store takes). But in the Worker one 2400×9898 image peaked at 531 MB, against its 128 MB. Nor is it needed, since the image hash already proves two decoders agree. So what's shared is the differ, the Worker stays a cache, and `selfie review` never needs its container's browser, since Node runs the differ as it is.

**What do agents get instead of `diff`?** `current`, `golden`, `pixelDiff`, and `hunkGroups` stay. `diff` goes, at `schemaVersion: 2`. An agent that wants the picture runs `selfie diff <batch> <story>`, which paints the highlight to a file and prints its path, and `next[]` says so.

## Steps

Each shipped alone, and changed the specs it touched.

| # | Step | Code | Removes or unlocks | Risk | Done |
|---|---|---|---|---|---|
| 0 | Fix the two bugs | `ui/src/worker/app.ts` hands `hostedReviewSource` a lazy `actor`, awaited only by `batchView` and `decide` in `ui/src/server/hosted.ts`, so an image or a diff never asks the auth adapter. `part()` in `ui/src/client/crosscuts.ts` counts failures and retries a 429 or 5xx, and `CrosscutOffers.tsx` says how many stories it couldn't look at | The cloud's batch page works signed in | Small | #112 |
| 1 | Make the differ portable | `cli/src/hunks.ts`, `explain.ts`, and `diff.ts` move to `ui/src/shared/differ/`, typechecked with no Node or DOM types, as `store/tsconfig.core.json` does for the store. `createHash("sha1")` becomes a synchronous hash in TypeScript, and `Buffer.compare` a loop. `diffImages` returns `{ diff, mask }`, with `paintDiff(current, mask)` in `diff-image.ts` | Everything after. Nothing changes: the fixtures' diff PNGs stay byte for byte | Speed without native SHA-1, against 13 ms a pair now. A weaker hash must never change a hunk | #114 |
| 2 | Keys in the differ | `hunkKeysOf` in `ui/src/shared/crosscuts.ts`, over RGB. The browser's `keyOf` hashes the same bytes, and `decoded()` checks the image hash. One fixture's keys are pinned from both sides | Keys can be cached. Measures the canvas in Chrome, Firefox, and Safari | Crosscuts accepted in `localStorage` are forgotten once, which undoes no approval | #113 |
| 3 | The cache | `StoredDiffs` becomes a store of derived blobs, with the routes above. `selfie review` writes records to `Project.diffs` and reuses them, which is the diff cache `docs/specs/cli.md` → Future wants. `selfie push` sends them. The old routes stay | A batch's records in one request | A new CLI gets a 404 from an old Worker, which push must take as nothing to send | #115 |
| 4 | The differ in a browser | `ui/src/client/differ.worker.ts`, and one `recordOf(pair)`: memory, then `derived/read`, then compute. A list's stats, a story's hunks, and crosscuts all read it. `RenderRow.pixelDiff` goes | 143 diffs and 286 images become one request. The cloud list gets pixel stats. A pair nobody pushed gets a diff. `review.json` has no reader | A cold batch's time, unmeasured. Screens' stories need the differ injected | #119 |
| 5 | Paint in the browser | `ImageCompare.tsx` draws the diff layer from the mask, and `settledDiffImage` fades settled hunks in it | Nothing asks for a diff image | Memory on a tall image | #116 |
| 6 | Delete diff images | `diffStats`, `diffImage`, the `/diffs` routes, the 32-pair cache in `cli/src/ui.ts`, the PNG in `uploadDiffs`, and `review.json` with its reader and writer all go. `StoredDiffs` keeps only derived blobs, as `DerivedBlobs`. `selfie review` writes no `diff.png`, and `selfie diff` is added. R2's `diffs/` is deleted once the Worker that reads it is gone (`OPERATIONS.md` → Deleting R2's diff images) | The storage, and a schema nothing could change | Agents reading `diff` break: the README, the quickstart skill, and the changelog say what to do | #118, #120 |
| 7 | Later: any two checkpoints | One route and a page | The feature | None to this design | Later |

## Decisions

Agreed with the owner on 2026-11-30.

| Decision | Agreed |
|---|---|
| What an agent gets in place of `diff` | `selfie diff`, on demand |
| Whether to cache the mask | No. Cache it only if step 4 measures a story's page as slow |
| The browser's decoder | A canvas, with the image-hash check. Add libwebp as wasm, which needs `'wasm-unsafe-eval'` in `pageHeaders`, only for a browser that step 2 finds failing |
| Whether an uploaded key may approve | Yes, fully trusted. Accepting a crosscut approves images nobody opened, on an uploader's keys, as it already does on an uploader's `PixelDiff`, and uploading takes the same write access as approving (`docs/specs/sync.rationale.md` → What a store takes). Revisit when anyone else can upload, such as a fork's render pass (`docs/specs/access.md` → Future) |
| Whether `selfie ui`'s server computes a miss | No. It's a cache, as the Worker is, and the local browser writes back what it computes. One path, used every day |
| Whether a cloud browser may write back | Not yet. Only the route's access check would change |
| `selfie flakes`' picture | Keep writing it, painted by `paintDiff`. One file per flaky story, replaced each run |
| Where the differ lives | `ui/src/shared/differ/`, since the CLI already takes `selfie-ui/hunks` and `selfie-ui/crosscuts` |
