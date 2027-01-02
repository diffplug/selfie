# UI

> Status: built — the local review UI, served by `selfie ui`. It runs on one person's machine with no login. Deploying it is `cloud-deploy`; see `## Future`.
>
> - See `docs/specs/glossary.md` for batch, render, reference, decision, and environment.
> - Owns the routes, the seam a platform implements, and what each screen must show. `docs/specs/access.md` → Local review server owns who may reach it. `docs/specs/cli.md` → ui owns the command, and → Library the facts it shows. `docs/specs/renders.md` owns what the facts mean.

## Package

Source of truth: `ui/`.

| Path | Holds |
|---|---|
| `ui/src/shared/api.ts` | The JSON on the wire, and `ReviewSource` |
| `ui/src/shared/hunks.ts`, exported as `selfie-ui/hunks` | Grouping a diff's hunks for showing, for the client and the CLI's document |
| `ui/src/shared/differ/`, exported as `selfie-ui/differ` | The differ: a pair's hunks, their kinds, and its mask (`docs/specs/cli.md` → Review), for the CLI and the browser's differ; tests in `ui/test/differ.test.ts`, and in `cli/test/hunks.test.ts`, `explain.test.ts`, and `units.test.ts` |
| `ui/src/shared/diff-image.ts`, exported as `selfie-ui/diff-image` | How a diff image is drawn: `paintDiff` from a mask, what didn't change, and where something was taken away, for the CLI |
| `ui/src/shared/lineup.ts` | How a pair lines up: a gap wherever one image has rows the other hasn't, what's changed once they're open, each change's color, and the mask as light; tests in `ui/test/lineup.test.ts` |
| `ui/src/client/differ.worker.ts`, `ui/src/client/differ.ts` | The browser's differ: a Vite module worker that decodes a pair through `ui/src/client/pixels.ts`, diffs it, and makes its record, lines it up, or paints its light, and how a page asks it for each ([Screens](#screens)) |
| `ui/src/client/records.ts` | Where every page gets a pair's record ([Screens](#screens)); tests in `ui/test/records.test.ts` |
| `ui/src/shared/crosscuts.ts`, exported as `selfie-ui/crosscuts` | What a [crosscut](#screens) is, each hunk's key, which to offer, and what redrawing one leaves; tests in `ui/test/crosscuts.test.ts`, in `cli/test/crosscuts.test.ts` against the real differ, and in `cli/test/hunk-keys.test.ts`, which pins a fixture's keys as `PartlyAccepted` in `ui/src/client/DetailScreen.crosscuts.stories.tsx` pins them from a browser |
| `ui/src/shared/notes.ts`, exported as `selfie-ui/notes` | What a note says, and whether it's pending (`docs/specs/feedback.md`) |
| `ui/src/shared/renderProgress.ts`, exported as `selfie-ui/render-progress` | A render's estimate and how it's said, for the client and `selfie flakes`; tests in `ui/test/renderProgress.test.ts` |
| `selfie-ui/sync`, `selfie-ui/sync-api` | `docs/specs/sync.md` → Routes |
| `ui/src/server/app.ts`, exported as `selfie-ui/app` | The routes under `/api`, over a `ReviewSource`, on Hono, and `sameOriginWrites` and `pageHeaders`. It re-exports the wire types |
| `ui/src/server/storybook.ts`, exported as `selfie-ui/storybook` | A hosted Storybook's headers and kept built Storybooks, for any platform |
| `ui/src/server/local.ts`, exported as `selfie-ui/local` | Node's serving, the allowed hosts, and hosting a Storybook's directory |
| `ui/src/server/dev.ts` | The client from its source, through Vite, for `--dev` |
| `ui/src/client/` | The React client, on Primer, built by Vite into `ui/dist/` |
| `cli/src/ui.ts` | `localReviewSource`: a `ReviewSource` over a repository, through the CLI's library |
| `ui/.storybook/`, `ui/src/client/*.stories.tsx`, `ui/src/client/stories/` | Every screen as a story, and the sign-in page, those that add a repository, and `selfie.dev`'s, which Selfie reviews itself by ([Stories](#stories)) |
| `ui/storybook-fixtures/` | Images generated before each build of the Storybook, at the paths the server answers. Not in Git |

- **Must keep `ui/src/server/app.ts` free of anything specific to a platform**: no Node, no file, no Git. It knows Hono, `selfie-store`'s core, and `ReviewSource`. `cli/test/ui-*.test.ts` checks what it loads.
- **Must keep `ui/src/shared/differ/`, `ui/src/shared/diff-image.ts`, and `ui/src/shared/lineup.ts` to Web-standard types, with no Node or DOM**, so the same differ runs in Node, a browser's Web Worker, and a Worker, **and `ui/src/client/differ.worker.ts` to what a Web Worker has**. `tsconfig.differ.json` checks them, as `store/tsconfig.core.json` does the store's core (rationale).
- **Must have `selfie-cli` depend on `selfie-ui`, never the reverse** (rationale). `docs/specs/cli.md` → ui owns how it loads it.
- **Must define what crosses into `selfie-cli` once, in `ui/src/shared/api.ts`.** `isDecidable` and `isImageHash` are in `selfie-store`, since the client, the routes, and the CLI all need them at runtime.
- **Must use Primer's components and tokens**, with `ui/src/client/styles.css` for layout only, and pin Primer's versions. Exceptions are the Selfie artwork in `branding/` and the list of every story, which uses Storybook's own icons and their colors ([Screens](#screens)).
- **Must use `branding/logo-icon.svg` for the review page's home-link mark and `branding/favicon.svg` for its favicon**, bundled by Vite for both local and hosted review pages: the favicon as a content-addressed asset under `/assets/`, and the mark inlined into the script bundle as a `data:` URI while it stays under Vite's 4 KiB inline limit.
- **Must follow Primer's color mode from the system**, light or dark.
- **Must serve the client from `ui/src/client/` with `--dev`, updating an open page as its files change, over the review server's own port**, so a terminal's proxy to that port carries the updates too, and behind every check in `docs/specs/access.md` → Local review server. **Never load Vite without `--dev`**, since the published package has none. An edit to anything the server runs needs a restart (rationale).
- **Must keep `ui/dist/`, and the Storybook addon's `ui/dist-addon/`, out of Git.** `prepare` builds them on `pnpm install`, `pnpm test` in `ui/` builds them, and so does `pnpm build:ui` (rationale).

## ReviewSource

Source of truth: `ReviewSource` in `ui/src/shared/api.ts`.

| Method | Returns |
|---|---|
| `batchContext(batchId)` | HEAD and its branch, which a batch's commit is told apart from, and in the cloud, the open pull request from the batch's branch |
| `storiesView()` | Every story of the hosted Storybook, each with its newest render at HEAD ([Every story](#screens)) |
| `reviews()` | What's up for review in the cloud (`docs/specs/cloud.md` → Pages), or null on someone's own machine |
| `render(stories)` | Records a batch of those stories from the hosted Storybook, and says which |
| `renderProgress()` | How far that render has got, or null with none in flight |
| `batchView(batchId)` | A `BatchView` ([Recomputing](#recomputing)) |
| `unchanged(batchId)` | The batch's unchanged rows |
| `approvedSince(batchId)` | Its base, and its rows of what's been approved since that (`docs/specs/renders.md` → Approved since a base) |
| `sinceBase(batchId)` | Its base, and its rows of what's changed since that, approved or not (`docs/specs/renders.md` → Changed since a base) |
| `decide(batchId, decision, targets)` | The new `BatchView` |
| `session(known)` | The newest batch recorded on its branch, and what pages keep ([Kept](#kept)), on someone's own machine, and refuses with `read-only` in the cloud |
| `keep(key, value)` | Keeps a value for the page, or forgets it with null ([Kept](#kept)), on someone's own machine, and refuses with `read-only` in the cloud |
| `image(hash)` | Stored bytes, or null |
| `derived(tag, pairs)` | Each pair's derived blob under that tag, as kept, in order, or null for one not held (`docs/specs/store.md` → Derived blobs) |
| `keepDerived(pair, tag, bytes)` | Keeps what a page worked out of a pair under that tag, as sent, on someone's own machine, and refuses with `read-only` in the cloud |
| `keepCapture(png)` | Keeps a capture of a live story as any image is, and gives its hash, on someone's own machine, and refuses with `read-only` in the cloud (`docs/specs/feedback.md` → Live notes) |

On someone's own machine, a `LocalReviewSource` also has its project's `scope` ([Kept](#kept)) and its folder's name, which the local server puts in the page it serves ([Routes](#routes)).

- **Must throw an error with a `code` to mean a status.** `ERROR_STATUS` in `ui/src/server/app.ts` maps them, and any other error stays in the server's log, with a generic message to the page.
- **Must give every error answer its own error code, and log the error under it**, by `errorCodes` in `ui/src/server/http.ts`: eight random characters of Crockford's base 32, as `error.id` in JSON and as a last line, `Error code: <id>`, in plain text. A 5xx's log line has the error that caused it. **Must log of a path only the routes' own words and IDs**, by `loggedPath` there, since the rest can name a private repository, story, or file. A code is what lets someone who saw an error find it in the log (rationale).
- **Must show an error's code on a line of its own under its message**, `Error code: <id>`, wherever the page shows an error the server answered with. An error the page found itself, such as not reaching the server, has no code.

## Routes

Source of truth: `ui/src/server/app.ts`; tests in `cli/test/ui-*.test.ts`.

| Route | Does |
|---|---|
| `GET /api/stories` | `storiesView` |
| `GET /api/reviews` | `{ reviews }` |
| `GET /api/batches/:id/context` | `batchContext(id)` |
| `POST /api/renders` | `{ stories }`, which `render` records as a batch |
| `GET /api/renders/progress` | `{ progress }`: `{ total, finished, startedAtMs, firstStoryStartedAtMs }`, or null with no render in flight. `startedAtMs` is when the render was asked for, and `firstStoryStartedAtMs` is null until its first story starts. Both are milliseconds since the epoch, on the clock the page shares with a local server (rationale) |
| `GET /api/batches/:id` | `batchView` |
| `GET /api/batches/:id/unchanged` | `{ rows }` |
| `GET /api/batches/:id/approved-since` | `{ base, rows }` |
| `GET /api/batches/:id/since-base` | `{ base, rows }` |
| `POST /api/batches/:id/decisions` | `{ decision, renders: [{ story, imageHash, goldenHash? }] }` |
| `GET /api/session` | `session`, as `{ latestBatchId, version, kept }`, with `?version=<n>` for `known`, and `kept` null when it's that version |
| `PUT /api/kept/:key` | `{ value }`, text of at most `MAX_KEPT_CHARACTERS`, a million, or null, for a key under `selfie:` of at most `MAX_KEPT_KEY_CHARACTERS`, a thousand, and answers `{ kept: true }` |
| `GET /api/images/:hash` | The stored file, with its media type |
| `POST /api/derived/read` | `{ tag, pairs }`, at most `MAX_DERIVED_PAIRS`, 200, each `{ current, golden }`, answers `{ held }`: each pair held under that tag, in the order asked, with its `text` as it was kept, for `readRecord` (`docs/specs/system.md` → A pair's record). `fetchDerived` in `ui/src/client/api.ts` sends as many as a list takes |
| `PUT /api/derived/:current/:golden/:tag` | `keepDerived`, with the body as it's sent, at most `SYNC_LIMITS.derivedBytes`, 64 KiB, and answers `{ stored: true }` |
| `POST /api/captures` | A PNG of at most 16 MiB, sent as its bytes, for `keepCapture`, and answers `{ imageHash }`. One that isn't a PNG, or doesn't decode, is `bad-request` |

| Status | `error.code` | When |
|---|---|---|
| 400 | `bad-batch-id`, `bad-image-hash`, `bad-request` | The request can't mean anything |
| 401 | `not-signed-in` | A decision in the cloud from someone who isn't signed in (`docs/specs/access.md` → Who can do what) |
| 403 | `may-not-approve` | A decision in the cloud from someone signed in whom GitHub doesn't let write to the repository |
| 403 | `bad-host`, `bad-origin`, `bad-request-kind` | `docs/specs/access.md` → Local review server |
| 403 | `read-only` | What only `selfie ui` does, asked of the cloud: rendering, keeping what a page worked out or captured, and the session and what it keeps |
| 404 | `unknown-batch`, `unknown-image`, `unknown-story`, `not-found` | |
| 409 | `render-busy`, `render-failed`, `stale-decision`, `no-actor`, `batch-not-finished` | The request can't apply to the data as it stands |
| 413 | `derived-too-large`, `body-too-large`, `storage-refused` | A derived blob past `SYNC_LIMITS.derivedBytes`, a JSON body past what its route takes, or a kept value past what pages may keep ([Kept](#kept)) |
| 500 | `bad-config` | The repository's config can't be used as it stands (`docs/specs/cli.md` → Configuration) |

On a hosted Storybook's own origin (`docs/specs/access.md` → Local review server), `selfie-ui/storybook` serves each kept built Storybook's files at `/built-storybooks/<hash>/`, and locally the directory as it stands is at `/`.

- **Must give a kept built Storybook's files `Cache-Control: private, max-age=31536000, immutable`**, since a kept built Storybook never changes, and the directory as it stands `no-store`, since a rebuild does.
- **Must send a kept built Storybook's files gzipped, as they're kept, with `Content-Encoding: gzip`, whatever the request accepts** (`docs/specs/store.md` → Built Storybooks), since every browser takes gzip.
- **Must refuse an image hash that isn't 64 lowercase hex digits before it reaches the store.**
- **Must give images `Cache-Control: private, max-age=31536000, immutable`**, since they're addressed by content (`docs/specs/access.md` → Local review server), and every other API answer `no-store`.
- **Must send both the current and reference hashes of each story being decided**, including a null for a missing side. On a comparison since the base, send the batch's own comparison with approvals. **Must refuse a stale request as a whole** with `stale-decision` (`docs/specs/renders.md` → Decisions, rationale).
- **Must answer `derived/read` from what's kept alone, and never work out a record that's missing**, on someone's own machine as in the cloud, so a page has one way to get a record wherever it is: read it, or work it out itself (rationale).
- **Must keep a derived blob a page sends as it's sent, never parsing it, checking only its two hashes, its tag's shape, and its size, refusing a larger one with `derived-too-large`**, as the sync routes keep what a push sends (`docs/specs/sync.md` → What a store takes). Only `selfie ui`'s source keeps one, and a hosted one refuses with `read-only` (`docs/specs/access.md` → Who can do what).
- **Must read a body no further than its route takes, as the sync routes do** (`docs/specs/sync.md` → Routes): `derived/read`'s at most `SYNC_LIMITS.hashesBytes`, and `renders`' and `decisions`' at most `SYNC_LIMITS.jsonBytes`, refusing more with `body-too-large`.
- **Must refuse a bulk request no differently from a single one.** Nothing on the server knows "all": the client sends what it showed.
- **Must compare a batch at most twice for a decision, and once for anything else**, never reading unchanged rows unless a route asks for them. What's approved since a base also compares it with that base's approvals, and a page reads that once.
- **Must serve any page but `/assets/*` and `/api/*` as the client's one document**, with `no-store`, and a missing asset as 404. **On someone's own machine, must name in it the source's scope as `<meta name="selfie-scope">` and its folder as `<meta name="selfie-folder">`**, as the Worker names a cloud page's project (`docs/specs/cloud.md` → Pages).

## Recomputing

Source of truth: `localReviewSource` in `cli/src/ui.ts`, `useBatch` in `ui/src/client/hooks.ts`.

- **Must answer every action with a `BatchView` computed afresh through `summarizeBatch`, from the comparison made after it, and show only that.** The client holds no verdict of its own.
- **Must read the batch once when the window regains focus**, since the CLI or another tab may have decided, and say so if the server can't be reached.
- **Must read the batch again when a decision fails, and count one that couldn't reach the server, or was answered 429 or 5xx, as recorded when that read shows the server holds it**, as it does when it kept the decision but its answer was lost, so the page doesn't say it failed.
- **Must send a batch's decisions one at a time, in the order they're made, and take each as soon as it's made**, so none waits for the one before, and every answer is newer than the last one shown. **Must read a batch, as a page opens it or the window regains focus, only once its decisions on their way have their answers**, since a page can go and come back while one is, as going back to the story an approval moved on from does, and its answer goes to the page that went.
- **Must read what's approved since a batch's base, what it changed since then, and its unchanged rows apart from the batch, each until it's answered once**, the unchanged rows only once something on the page wants them. One that failed is read again when the window regains focus, and until it's answered the page says it couldn't be read, never as an action that didn't happen.
- **Must abort a read that a newer read or an action's answer supersedes**, so a slow read can't undo an action.
- **Must keep the objects of rows a new `BatchView` didn't change**, by story, hashes, and decision, so only a changed row re-renders.

## Kept

What a page keeps between visits: its notes (`docs/specs/feedback.md`), which crosscuts are accepted, and whether the shelf is open, each text under a key beginning `selfie:`. Source of truth: `ui/src/client/kept.ts`, `cli/src/kept.ts`, and `moveOldKept` in `cli/src/ui.ts`; tests in `ui/test/kept.test.ts` and `cli/test/ui-kept.test.ts`.

- **Must keep it in this browser's `localStorage` in the cloud**, which every project's pages on the origin share, since nothing there keeps a page's things yet.
- **Must keep it on someone's own machine in one store for the person, the SQLite database `<home>/local-storage.db`** (`docs/specs/cli.md` → Local data), **which every run of `selfie ui`, for every project, reads and writes as the cloud's pages share an origin** (rationale). It's beside the projects' stores, never in one. **Must create it readable only by its user**, as SQLite then creates its `-wal` and `-shm` files.
- **Must name a page's keys for its project as the cloud does, under its scope** (`SCOPE` in `ui/src/client/base.ts`): in the cloud its base, `/<owner>/<repo>`, and on someone's own machine the `selfie-scope` its page is served with ([Routes](#routes)), which is the name of the project's directory (`docs/specs/cli.md` → Local data), the same for every worktree and clone of a repository (rationale). Worktrees stay apart by the branch in their notes' key (`docs/specs/feedback.md` → Where notes are kept).
- **Must hold each key and its text as a row of one table, and the store's version as the database's `user_version`**, 0 before anything is kept.
- **Must make each write read the key's value, make its one change, and add one to the version atomically, with no other write between its read and its commit** (rationale). **Must write nothing, and leave the version as it was, for a change that leaves the value as it was.**
- **Must refuse a write that would leave more than 5 MiB, 5,242,880 characters, of keys and values together, as `storage-refused`, as a browser's `localStorage` refuses one**, and never refuse forgetting a key (rationale). The page says so as it says the browser refused it.
- **Must give the store's version with each session read, and send what it holds only when the page's `version` isn't the newest**, since a page reads every 2 seconds and the store holds every project's keys (rationale). **A local page must send the version of what it last took.**
- **Must move what a worktree's pages kept before, in `kept/<hash of the folder>.json` in the project's directory, into the store when `selfie` or `selfie ui` starts there**: its `selfie:notes:` joined with the notes under the notes key of the worktree's branch, or with none its commit, matching notes as removing one does (`ui/src/shared/notes.ts`), and every other key as it was where the store has none. **Never write over another value of a key the store has, and never delete what wasn't moved**: the file is deleted once all of it is in the store, and otherwise keeps only what wasn't, which is said on stderr, as a move that fails is (rationale).
- **Must read it all before a local page first draws, and again every 2 seconds while the page is showing and no read is on its way, and when the window regains focus**, so another tab's change reaches this one, and never let a read that started before a change, or while one was on its way to the server, undo it.
- **Must make each change from the key's value as the page has it, take effect on the page at once, and answer whether it was kept.** A change gives the same value whenever it's made on the same one, and the same again when made on its own value, since a change whose answer was lost may have been kept (rationale).
- **Never send a local page's change before a read of the server has worked, trying one first**, since a key's value is sent whole and one made on nothing would replace what the server holds (rationale).
- **Must send a local page's changes of one key one at a time, in the order they were made**, so the one the server ends with is the last.
- **Must keep each change that couldn't be kept, and make it again on what every later read brings, until a later change of the same key is kept**, which carries it, or a read finds them already in what the server holds, as when it kept one but its answer was lost, so a note lasts as long as the page, the next change to its notes keeps it too, and nothing another tab kept is lost. A note's failure is said on the shelf (`docs/specs/feedback.md` → The shelf).

## Which batch

- **Must link [every story](#screens) to the newest finished batch at HEAD in the project's environment, as the batch to review.** A batch still recording, or crashed, is listed on its commit's other batches and can't be opened (`docs/specs/renders.md` → Crashes and retries).
- **Must say when a newer batch exists at the viewed batch's commit, on a batch's own screens.** On [every story](#screens), a story's page says instead when its render isn't that story's newest.

## Screens

Source of truth: `ui/src/client/`.

| Path | Screen |
|---|---|
| `/` | Every story, and where this commit stands |
| `/stories/:story` | One story, from whichever batch its newest render was from when the page opened it |
| `/batches/:id` | The batch |
| `/batches/:id/stories/:story` | One render, in the filter from the query |

- **Must act on an answer, by moving on or by saying what was decided, only if the page is still where it was asked from** (rationale). Filtering the list on every story keeps it there, and filtering it on a story's page doesn't. An approval moves on before its answer, so where it was asked from is the story it moved on to ([One render](#screens)).

**The top bar** says what a page is looking at, holds what to do about it, and stays in view as the page scrolls, except on a phone. Source of truth: `ui/src/client/TopBar.tsx`, `ui/src/client/strip.ts`. Each screen fills it in, through `InTopBar`.

- **Must say on every page of a batch what's being compared:** the open pull request from its branch, linked to GitHub, or with none known its branch; its commit, and whether it was dirty; and what that's compared with, which is what's approved, or a base while that's what's shown.
- **Must say on the batch's page, where there's room, how many stories changed, were added, were removed, and failed, and on all of a batch's pages how many are undecided**, leaving out what's rejected, or that nothing blocks it.
- **Must offer on the batch's page to approve all that's undecided, and to review it from the first**, and once nothing's undecided, the way back to the pull request.
- **Must have, on a story, its name, its place among the stories, previous and next, the way up to the list it's from, and its decision**, which is Approve, Reject, or Undo approval ([One render](#screens)), or rendering it if it has no render. **Must keep the decision's buttons where they are from story to story, and their room on a story with none**, so the strip beside them never changes width.
- **Must say on every story, and on each one's page, the built Storybook, its commit and branch, and whether it's clean.**

**The strip** is the stories a story is one of, in the top bar, each a square in the list's order: every one that differs, on a batch's pages, or whatever else Show picks from, and every story, on every story's.

- **Must keep a story in the strip once it's decided, or when a filter or search leaves it out of the list**, so a story never changes its place among them (rationale). Previous and next still go by the list.
- **Must draw, when there isn't room for a square each, a line over all of the stories, and as many squares as fit, never fewer than `LEAST_SQUARES`**, with the story on screen among them, and mark which part of the line they are.
- **Must move the squares no further than keeps a few beyond the story on screen, so one that's clicked stays by the pointer, and slide them there**, unless someone asked for less motion (rationale). Only a story that was out of sight is put in the middle.
- **Must color a pixel of the line that's over several stories by the one that most needs someone:** rejected, then failed, undecided, approved, and one that needs no decision (rationale).
- **Must make the story on screen stand out from every other square at a glance, by its size as well as its color**, whatever its standing. Only a square that's pointed at is as tall, and its ring is gray.
- **Must tell each standing apart by more than its color**, in a square and on the line.
- **Must open a story from its square, or from its place on the line, and name it, with its state and standing, as soon as it's pointed at.** The strip is for a pointer only, and hidden from a screen reader, since the list has the same stories in words.

**A batch's pages** have the same list at their left, of what differs, which is what's changed, added, removed, or failed, narrowed by what Show says, and showing what's unchanged only if that's what Show asks for. Next and previous go down that list, as far as it's narrowed. The list is where a batch's stories are: there's no table of them on the right.

- **Must keep the list in the order the tree of every story it could show reads in, however it's narrowed**, so a filter or a decision never moves a folder, and next and previous go down the list as it reads, from a story a decision just took out of it too.
- **Must say more of each story as the list is dragged wider:** its state and decision, then its pixels on a batch's pages, from its pair's record once that's had, or when it was rendered on every story.

**A pair's record** is where a page gets what the differ makes of two images: a list's pixel stats and its filter for moves and spacing, one render's stats and hunks, and the keys crosscuts are found by (`docs/specs/system.md` → A pair's record). Source of truth: `ui/src/client/records.ts`.

- **Must take a pair's preview record from what this tab holds, then from what the server keeps, then from the browser's differ, and never from a review's stats**, which are by story, and of whatever its row was compared with when it was reviewed.
- **Must read every record asked for at once in as few `derived/read` requests as `MAX_DERIVED_PAIRS` allows**, so a batch's records are one request, where its diffs were one a pair (rationale).
- **Must work out, in the Web Worker, a pair the server holds no record of, or one `readRecord` can't make sense of, and every pair when the server answers the read with 404**, as one from before records does (rationale). It decodes both images, uses them only if they hash to the images they were fetched by, and makes the record with `recordOf`, so it's the record Node makes.
- **Must keep a record it worked out on `selfie ui`'s server, and never in the cloud**, so no page on that machine works it out again (rationale). One past `SYNC_LIMITS.derivedBytes` isn't sent, and a refusal loses nothing but the keeping.
- **Must ask for a list's records, and those crosscuts are looked for in, ahead of anything on screen**, so a story's own record and lineup never wait on a batch's.

- **Must say a story is renamed if it's added and a removed story's reference is its very image**, one to one, and the closest names first where several share an image (rationale). The list has it once, under its new name, or under its old one where Show leaves out the new one, as `undecided` does once that's approved. This is only to look at: to decisions they're still one added and one removed.

**The batch** shows, in order: any [repeated changes](#screens); its commit, batch ID, whether its pixels were rendered earlier and by which batch, dirty state, environment, and decision actor; a warning if it was recorded dirty; the counts; blockers; and the differences.

- **Must group blockers by reason, in words, and offer each as a filter of the list.**
- **Must keep the filter, text and state, in the URL, and nowhere else**, so back, reload, and next and previous all follow it.
- **Must match the text against each story's ID, title, and name, every word in any order and ignoring case, in the list and in Differences alike**, so Differences narrows to what the list does.
- **Must list unchanged stories only when asked**, by the `unchanged` filter, which is when they're fetched.
- **Must say so when a batch has changes approved earlier, and how to see them**, by the `approved-earlier` filter, with what they're compared with. Each opens as any changed, added, or removed render does, between what it replaced and this image, saying where it was approved, with a link to that, and offering no decision (rationale).

- **Must say what a batch changed since its base, approved or not**, by the `since-base` filter, with a count beside the others. Each opens between the base's image and this one, and takes a decision only where the batch's own comparison has that very image to decide on, which is where the decision goes (rationale).
- **Must say when what needs a decision wasn't changed by this commit's history, but inherited from its base**, where nobody approved it, with how much was changed since the base, and that approving it here counts for the base's branch once merged (rationale).
- **Must keep each row's decision since the base as the batch's own row for that image last said**, so a decision shows at once, with no read but the one every action answers with.

**Bulk approval:** approve all that's undecided, from the top bar, or all of that the current filter shows, from Differences. Nothing undoes approvals in bulk but `selfie unapprove`.

- **Never offer to approve in bulk what's already approved, and offer no bulk approval once nothing is undecided.**
- **Never approve a rejected story in bulk, or by accepting a crosscut**, since it waits on the agent (`docs/specs/feedback.md` → Rejecting).
- **Must confirm every bulk approval in a dialog, with the count, how many are changed and added, and which stories.** Focus starts on Cancel. Accepting a crosscut is the exception: it's already a decision on what it covers.
- **Must hold the rows in the dialog from when it opens, and send those**, so what it listed is what's sent, whatever a filter or a read does meanwhile.

**Repeated changes:** a crosscut is one change repeated across stories (`docs/specs/glossary.md`). Source of truth: `ui/src/shared/crosscuts.ts`, `ui/src/client/crosscuts.ts`, `ui/src/client/CrosscutOffers.tsx`.

- **Must keep all of this out of the store.** It adds no route and no table, and sends only approvals, through the same route any decision takes. Which crosscuts are accepted is [kept](#kept), by batch, so a reload keeps them, and another batch or person doesn't have them (rationale).
- **Must look for crosscuts only for someone who [may decide](#screens)**, since nothing else can come of it, and fitting stragglers decodes images.
- **Must look for crosscuts on any of a batch's pages, and show how far along that is only on the batch's own** (rationale).
- **Must find a crosscut from each changed pair's own record, with its hunks and their keys** (`docs/specs/system.md` → A pair's record). **Must ask for local records together and work through hosted pairs a few at a time.** A hosted pair the browser can't verify counts as one it couldn't look at, even when there's a preview.
- **Must group raw hunks, not the groups a list shows, by the size of each side, and then by the SHA-256 of each side's pixels**, wherever in an image a hunk sits (rationale).
- **Must key a hunk as `<golden width>x<golden height>><current width>x<current height>:<golden digest>:<current digest>`, each digest the lowercase hex SHA-256 of that side's pixels as RGB row by row, as the store has them, or empty for a side with no pixels**, through `hunkKeysOf`, so Node and a browser give one pair the same keys (rationale). A key accepted before keys were RGB matches no hunk, and is ignored.
- **Must use pixels a browser decoded only if they hash to the image they were fetched by**, as the store computes an image's hash (`docs/specs/store.md` → Image identity). A pair either of whose images doesn't is one that can't be looked at, so it's in no crosscut, and counts among the stories it couldn't look at, without being tried again (rationale).
- **Must only group a hunk that can be redrawn on its own:** one with the same size on both sides, or one the whole width of both images. A narrower hunk that changes height only balances out with others in its column, so it stays a hunk to look at.
- **Must grow a crosscut, and never merge two:** once all are hashed, a straggler, which is a hunk whose pixels no other story has, joins the first crosscut of its size whose own pixels it's within a level of in every channel, on both sides (rationale). Crosscuts are tried most stories first, counting every story whatever's decided, so what a hunk joins doesn't change as images are approved. Only a hunk of at most `MAX_FIT_AREA` pixels, both sides together, is fitted, each story's images are decoded once for all of its hunks being fitted, and a crosscut's own pixels are held only while fitting.
- **Must offer, accept and undo crosscuts that go together as one:** those in exactly the same stories, each within `hunkMergeDistance` of another, and the same way apart in every place, on both sides (rationale). Every story counts, whatever's decided, so what goes together doesn't change as images are approved. Every hunk keeps its own key, and accepting holds them all. Its crop and outline are around all of them, and what's between them isn't part of it.
- **Must say which stories only fit a crosscut**, by how many beside its count, and on each as it's gone through, and list them after the stories that are exactly its pixels.
- **Must try a story again when the server or the connection refused it**, which is a 429, a 5xx, or no answer, as one cut off before its end is, whether to reading its record or to an image the differ or fitting fetched: twice more, after half a second and then two. **Must say how many changed stories it still couldn't look at, with a way to look again**, so what's offered never reads as all there is (rationale). Looking again keeps whatever it found. **Must look again by itself once a story it couldn't look at has its record**, as its own page asking again can give it, **and only when no look is running**: a record that comes during one waits for it to finish, so a look never starts over.
- **Must offer and accept only what one finished look found, over the stories it went through**, so a record that came after it never takes the stragglers out of a crosscut it fitted.
- **Must offer each crosscut at least 2 undecided changed stories have** (rationale), most stories first, once all of them have been looked through, each with how many stories and a crop of it before and after, with nothing drawn over the crop, so an outline never covers a hairline's change. An image with a decision isn't affected.
- **Must let someone go through a crosscut's stories before accepting it**, one crosscut at a time, starting with the first and moving on once it's accepted: previous and next through its stories, wrapping around, naming each with a link to it, and showing that story's crop and all of its image on each side as it is on record, with the crosscut outlined where that story has it (rationale).
- **Must move on by itself, to the first undecided story in the `undecided` filter, once an accept leaves no crosscut offered**, as approving a story moves on to the next, and never when the approval it made didn't go through (rationale). **Must then say on the batch's page that every crosscut is accepted, with the same way to the stories left as the top bar has**, which starts from the first undecided story in the list's order, where next and previous go from.
- **Must say on an undecided story's own page when its change is in an offered crosscut**, with how many other stories have it, and a way to go through that crosscut on the batch's page.
- **Must say what's accepted, and let each be undone**, which brings its hunks back, the ones that joined it too, and undoes no approval. Accepting holds the key of every hunk it covers, so a story's page redraws the ones that joined it too, wherever it's opened.
- **Must approve an image once every one of its hunks is an accepted crosscut, and only one not approved**, as part of accepting, without asking again, since pressing accept is the decision. **Never keep a crosscut accepted when that approval didn't go through**, so it's still offered to accept again.
- **Must redraw only on a batch's own pages.** One render's golden is drawn from a pair's images, and the browser's differ explains the hunks left again against it, with what's marked, lit, and said all from those, and it says that it's redrawn, that the golden on record hasn't changed, and offers that golden instead (rationale).
- **Must keep what's on the golden to a note on all of it while it's redrawn**, since a box on it is in pixels the golden on record doesn't have in that place. Its existing boxes aren't shown then.

**One render** shows its state and decision, pixel stats, and images.

- **Must offer Approve and Reject on an image that takes a decision here and isn't approved, and Undo approval on one that is.** Approving goes on as soon as it's made, never waiting for its answer (rationale), and undoing stays, since that image is likely to be looked at again. The last undecided image in the list waits for its answer, to say it was the last. One undone reads as "Approval undone", which is undecided, with who undid it. Rejecting is in [`docs/specs/feedback.md`](feedback.md) → Rejecting, and needs nobody signed in.
- **Must go on from approving or rejecting to the next undecided image in the list as it's narrowed, past any that's decided, and from the end around to the start** (rationale). Going through what's `rejected`, that's the next one that isn't approved. Source of truth: `nextWaiting` in `ui/src/client/filter.ts`.
- **Must read a story as approved from when approving it moves on, in the list, the strip, and what's next, until what the page reads says so itself or the approval turns out not to have gone through** (rationale). What the batch counts and says blocks it wait for the answer. Source of truth: `ui/src/client/approving.ts`.
- **Must say a decision that didn't go through on every page, wherever someone is by then, naming the story it was on, or how many, and why, with a way back to the one story it was on.** It stays until it's dismissed, or a later decision on the same stories goes through. Source of truth: `ui/src/client/unrecorded.ts`.

- **Must set a story's own image beside what it's compared with whenever it has more than one to look at**, as an added story does with a note on an older image, and let someone flip between the two in a view that fills everything under the top bar and beside the list, with nothing in it that changes height from story to story. Its own image is its current one, or with none, its golden. Source of truth: `ui/src/client/ImageCompare.tsx`, `ui/src/client/sides.ts`.
- **Must line the two up wherever they're both in view**, with a hatched gap wherever one has rows the other hasn't, so what only shifted is level in both and isn't marked as a change (`ui/src/shared/lineup.ts`). This is for showing only: a decision, a crosscut, and how many pixels differ come from the differ on the images as they are, and how many places changed, where, and how large, from how they line up. **Must keep what a note is about in its own image's pixels**, since how the two line up can change while someone's writing it.
- **Must mark each change, in both views, in whichever of `LIGHTS` is least like its pixels in either image.**
- **Must flip, with `f` or a click, at once**, and then light everything that changed for a moment. Rows that came or went open or shut first, so the light is where things are. Held, `f` shows the other image only until it's let go. Source of truth: `ui/src/client/flip.ts`.
- **Must make the pointer, while flipping, a line with the current image to its left and the golden to its right**, with the gaps open, lit on the line at exactly the pixels that differ, and never let a nudge after a flip undo it.
- **Must draw along the top and the left of a flip where anything differs on that axis**, always in view.
- **Must flip between a story's own image and its golden, or with no other golden, the image its newest note is on**, so an unchanged story, whose golden is its current image, flips to the image when noted. With both, `w` puts the noted image in the golden's place, and back.
- **Must show a story's only image alone, under its state, and offer only to look closer** (rationale), which includes an unchanged story's, whose render and reference are one image: nothing beside it, no flip, and no word of them. It has no name unless the story failed, since then it isn't that story's render.
- **Must show both images around what changed, at one scale and place, and no larger than their actual size**, with a box on each change that wipes just it to the other image while it's pointed at. Changes too far apart to be read at once are shown in parts, which `n` and `p` go through.
- **Must show all of an image in a flip, at its actual size if that fits**, which is its width divided by `batch.scale`, in CSS pixels, so it's the size the page really was on every display. One that's too large is shown smaller, and a long page, which that would make too small to read, is folded into columns. `z` goes closer, where the pointer is, to actual size, or to the full width of a long page, with a map of it at the side, or larger than actual size from there, and back. Source of truth: `ui/src/client/looking.ts`.
- **Must draw nearest-neighbor only at a whole number of device pixels per image pixel, or at 3 or more, and smooth anything else**, as with a 2× image on a 1× display or a 1.5× image on a 2× display at actual size, since uneven blocks would look like changes.
- **Must keep any pixel that differs lit however small an image is drawn**, and light a change too small to notice as a spot large enough to see.
- **Must say what changed in a sentence and its numbers, in place of a list of hunks:** how many places, or where the one is, how large, whether the image's size changed and what only shifted, and whether it's too faint or too small to see easily. Source of truth: `ui/src/client/describeChange.ts`.
- **Must go to each change in turn while flipping, with `n` and `p`**, closer, and flip on it once it's there. Changes within `hunkMergeDistance` of each other are one.
- **Must link a render to its story in the very built Storybook that rendered its batch, if that's kept, or else the directory `selfie ui` hosts, and then say it may not match** (`BatchView.storybook`). A removed story has no link.
- **Must offer the live stories, closed and loading nothing until opened, and stay open or closed from story to story**: the kept built Storybook of the batch behind its reference, beside the batch's own, in frames (`docs/specs/access.md` → Local review server), each at the size its own image rendered at, which is the story's own (`BatchView.storyViewports`) or else its batch's (`RenderBatch.viewport`), and for the reference `RenderRow.goldenViewport`, whose batch may be in another environment, and scaled to fit, each saying why if it has none (rationale).
- **Must give a live story the keyboard only when it's clicked in**, taking focus back from one that focuses itself as it loads, so this page's keys keep working (rationale).
- **Must let someone reject a live story as it is, with `r` while pointing at it, or under it** (`docs/specs/feedback.md` → Live notes).
- **Must leave the browser's history alone when moving a live story along**, so Back leaves the screen as it does anywhere else (rationale).
- **Must go on flipping, or showing both images, when moving between stories**, where each starts with all of it in view, on its golden for a moment and then its current image, and must never show one story's image under another's name while it loads.
- **Must say when every image in a batch has a decision, and send someone on to the open pull request from the batch's branch, on GitHub, where it's merged or talked about, if there is one**, from the story they decided last and from the batch's page, and with none, from a story back to the list. Only the cloud knows a pull request, by `batchContext(id)`'s `pullRequest` (`docs/specs/cloud.md` → Pages).
- **Must line a pair up, and light it, in the browser, from the two images it shows, and never ask a server for either:** a Web Worker fetches and decodes both, uses them only if they hash to the images they were fetched by, and runs `diffImages`, off the page's own thread (rationale). The next story in the list is lined up once nothing on screen is waiting. **Must never wait on it for long**: past `LATE_MS`, both images show from their top left corners with nothing marked until it's done, and if it can't be, the page says why.
- **Must mark what a page is still working out for a render, a pair being lined up or lit, or still moving, and a list's pixels whose record is still to come, `data-pending`**, so its stories can wait for it ([Stories](#stories)).
- **Must explain each kind of render:** added has no reference, removed has no current and takes a decision on the story being gone, and failed shows its message.
- **Must say when a changed render is only moves and spacing, in the list, the pixel stats, and a banner, and that it still needs a decision**, and offer those as a filter of the list, so they can be approved together (rationale).
- **Must not offer a decision on what `isDecidable` says can't take one.**

**Every story** is the hosted Storybook's stories, nested and ordered as its own sidebar does them, and each with its newest render from the finished batches at HEAD in the project's environment, so several partial batches read as one (rationale). A story's page is that render's batch's, as it would be from that batch's own review.

- **Must say where this commit stands, in order:** the commit and branch; the built Storybook, how many stories it has, and whether it's from a clean checkout; and how many stories have a render (rationale). What's missing says what to do, the page moves on by itself as it's done, and with no renders it offers to render the first story, or all of them, opening that story's page after the first. In the cloud, with no checkout, it says what's up for review instead (`docs/specs/cloud.md` → Pages), which only this page asks for, since every story's page reads the list of every story again.
- **Must call a built Storybook clean only if nothing is uncommitted and it was built since HEAD last moved**, which is the most Selfie can know of a built Storybook it may not have made (rationale). Otherwise it says which, or both. Render requests follow `docs/specs/cli.md` → Checking the build.
- **Must withhold local rendering controls and show how to rebuild or confirm the output when the build check fails**, both on the list and on a story's page. Reading `setup.staleBuild` never confirms a build. **Must recheck while waiting on a stale build on either page**, even if no batch was recorded. **Must check again at render time**, even when the page saw `canRender`.
- **Must say, before rendering from uncommitted changes, what they are, that a render is marked so, how approvals count, and when the built Storybook itself is one of those files** (`docs/specs/renders.md` → Approvals).
- **Must keep the list beside `/` and each `/stories/:story`, on the left, as Storybook's sidebar is** (rationale), with what `/` says, or that story, on the right. A filter stays in the query from page to page, and may be cleared in one click.
- **Must nest by a story's title, keep the built Storybook's order, and use its names**: a top-level section, then a component, then each story, with Storybook's own icons and colors, so a person finds what they know from it (rationale). Only the sections start open. Moving to a story opens the way to it, and a filter opens everything. A folder someone opened or closed stays so, and any other is as these say, whatever the list held when it was first drawn. One folded or opened during a search is so until the search changes, which leaves it as it was before.
- **Must mark each story in the list with its state, in words for a screen reader and on hover, and with any caveat**, and give a story's decision and when it was rendered on its page.
- **Must list a story nothing has rendered, show it running at the project's environment's size, and offer to render it**, since it's still a real story to look at, and only rendering it says what size it declares. A note is on an image, so rejecting renders the story first, and then opens the rejection window. With no way to render here, it says what command does.
- **Must offer to render again whatever story is on screen, and every story with no render or one known to be from another built Storybook, as Render the rest**, which is how a change fans out to the rest of a Storybook, **and always to render all of them**. Asking for every story records a whole batch, not a filtered one, which can say what's been removed (rationale).
- **Must render only from the hosted Storybook as it stands, and one at a time**, refusing a second with `render-busy`. It never builds, since a page must not be able to run a shell.
- **Must say while it renders how long that's taken, from when it was asked for, and once there's an estimate, how many stories of how many are finished and about how long is left**, as in `12 of 568 stories, 0:14 elapsed, about 3:40 left`. The page reads the progress about once a second while rendering, and the time moves by itself between reads.
- **Must take the estimate as the stories left over the rate, where the rate is stories finished, failed or not, over the time since the first story started**, so starting a browser or downloading an image doesn't count against it (rationale).
- **Must show no estimate until 3 seconds after the first story started and at least one story has finished, and only the time elapsed before that** (rationale).
- **Must say the batch is being saved, not that nothing is left, once every story has finished.** Storing the images takes a while yet, with no estimate.
- **Must never read a story a filtered batch left out as removed**, through `newestRenders` in `selfie-store`. It takes that story from an older batch, or else lists it as not rendered.
- **Must say when a render is from uncommitted changes, or known to be from another built Storybook than the one hosted**, since a render is whichever is newest, not whichever is reliable.
- **Must leave out a story the hosted built Storybook no longer has**, and with no built Storybook at all, list only what's been rendered, and say so.
- **Must move next and previous through every story**, not through that story's batch. Decisions go to the batch that rendered the image.
- **Must say so whenever reading every story again fails**, over what was last read, until a read succeeds, and once on a story's page when its batch couldn't be read again either.
- **Must keep the render a story's page opened on until someone moves to another story, renders it again, or takes the offer of the story's newest, and say when it isn't the story's newest**, as `docs/specs/feedback.md` → A new batch says of a batch, while the list moves on by itself. A story with no render takes the first to come, since there's no image to change.

**Rejecting** and the shelf are in `docs/specs/feedback.md`, with what they add to these screens.

**Empty and failed:** an unfinished batch, an unknown batch, an unknown page, nothing matching a filter, nothing differing, and the server gone each have their own words and a way on.

## Keyboard

Source of truth: `useHotkeys` in `ui/src/client/hooks.ts`.

| Key | Where | Does |
|---|---|---|
| `j`, `k` | The batch, a render | Next and previous, in the current filter |
| `/` | The batch | Search |
| `a` | A render | Approve, then go to the next undecided |
| `f`, `s` | A render | Flip, or held, look at the other image; both images beside each other |
| `z` | A render | Closer, where the pointer is, and back to all of it |
| `l` | A render | Open or close the live stories |
| `r` | A render | Reject, then go to the next undecided once it's saved. Over a live story, reject it as it is |
| `c`, `r` | A story with no render | Render it, or render it to reject it |
| `w` | A render | Show the image a note was written on, or go back |
| `n`, `p` | A render | Next and previous change, or part of what changed |
| `Esc` | A render | Back to all of it, and then to both images |
| Arrows, Page Up, Page Down, Home, End | A flip, closer, with focus | Pan |
| `u` | A render | Back to the list, with focus on that story |
| `?` | A render | Lists these |

- **Must show each key where it acts, on screen or on hover**, but for `?`, which lists them all.
- **Must leave a key out of `?`, and have it do nothing, when there's nothing for it to act on:** with one image `f`, `s`, `n`, and `p`, with no image when noted `w`, and with no image at all `z` too.
- **Must ignore a key while someone is typing, a dialog is open, or a modifier is held, and ignore a held key's repeats**, so holding `a` can't approve one image after another unseen (rationale). A focused checkbox isn't typing.

## Stories

Source of truth: `ui/src/client/*.stories.tsx`, `ui/src/client/stories/`.

`pnpm selfie:review` builds them, and reviews them with Selfie.

- **Must have a story for every screen and state this spec lists**, including empty and failed ones, dialogs, and keyboard flows, which are play functions.
- **Must show a page in the layout the app does, with its tree and top bar**, so what's reviewed is what ships.
- **Must show a page that's its own document, each of the Worker's own and each of `site/`'s, whole and as it's served**: in a frame the viewport's width, laid out at the viewport's height and then grown to the page's, after its load, every image, and its fonts (`ui/src/client/stories/WholePage.tsx`). `.storybook/main.ts` serves what `site/`'s pages load at Storybook's root, as Cloudflare does, with its `index.html` as `home.html` (rationale).
- **Must list pages in the order someone moves through them, then the parts they're made of, then `selfie.dev`**, through `storySort` in `ui/.storybook/preview.tsx`.
- **Must show a screen through its props and fixtures, with no server.** Images come from `ui/storybook-fixtures/`, at the paths the server answers, so a screen doesn't know the difference, and the browser's differ draws a diff from them as it would from a server's. Each fixture pair's record is held before every story, through `holdRecords`, as a page holds what it read from a server, so a story never asks for one.
- **Must count a story as mounted only once nothing on it is `data-pending`**, through `mount` in `ui/.storybook/preview.tsx`, since Selfie's renderer can't see a Web Worker's work (rationale). A play function that moves to a render whose diff isn't drawn waits for it itself.
- **Must make fixture images real**, with their real hashes and records, from `cli/scripts/generate-storybook-fixtures.ts`, which makes them as Node does, so `selfie-ui` still doesn't depend on `selfie-cli`. `PartlyAccepted` in `ui/src/client/DetailScreen.crosscuts.stories.tsx` has the browser's differ make one pair's record, and checks it's the one Node made.
- **Must set on `<html>` and `<body>` what `ui/index.html` sets**, since Primer's themes read it (rationale).

## Accessibility

- **Must never show a state by color alone:** each has a word and an icon.
- **Must say a render's progress to a screen reader through a status of its own, which says the render has started and then changes at most every 30 seconds**, and never through the text that ticks (rationale).
- **Must label every control, use real buttons and links, and keep focus visible**, with Primer's own focus style or `--focus-outlineColor`. Checked with axe on each screen, at the time of writing (rationale).

## Scale

- **Must not read a blob to show a list.** Row data comes from `compareFromHistory` alone, and a list's pixel stats from records the page reads once it shows (rationale).
- **Must not read the unchanged stories until asked.**
- **Must not virtualize the list, or put `content-visibility` on its rows** (rationale).

## Future

`docs/specs/cloud.md` hosts these screens in a Worker, through `hostedReviewSource`. What's left of **Scope: cloud-deploy** (`docs/specs/system.md` → Build order), since neither a few projects nor the local UI need it yet:

1. **Move the review rules into platform-free code, and narrow `ReviewSource` to platform facts.** `storiesView` is the newest such rule that needs moving, beyond `newestRenders` itself. `render` is for a source with something to render with, so a hosted one says `canRender: false`. A hosted source needs the commits a batch reaches as one of those facts, to compare at all (`docs/specs/renders.md` → Approvals). A Worker can't load `selfie-cli`, which reaches Git, Docker, and the filesystem. `summarizeBatch`, `filterStories`, and `isDecidable` have moved to `selfie-store` already.
2. **Make the source a per-request factory, `(context) => ReviewSource`, with a client base path.** A hosted service has many projects and viewers, where `createLocalApp` has one project for its whole life, and a client that always asks at `/api`.
3. **Fit the Worker's budget.** The shared D1 limit is 1,200 requests per 5 minutes. One approve-and-next is 10 requests as measured on the local adapter: 6 for the decision, as measured before approvals, which read every reachable decision instead (read the batch, compare, write, compare, list the commit's batches), and 4 lookups for the next story's two images and its diff. That's 120 stories per 5 minutes, for every reviewer of every project, down from 15 requests and 80 stories before the comparisons were reduced. What gets it to about 3:
   - no D1 lookup per image, since a content address needs none before reading R2
   - answering a decision from the comparison and what the page already knows, and a version check or ETag on focus reads
4. **Serve less to a browser.** Each theme's CSS loaded only when used, since the CSS is 370 KB here.

Also its own guard in place of `loopbackHosts`, keeping `sameOriginWrites` and `pageHeaders` (`docs/specs/access.md` → Who can do what), and a way to serve `ui/dist/` from a Worker.

### Not built

- Picking up a render's progress on a page opened or reloaded while it runs. `GET /api/renders/progress` would answer it, but only the page that asked shows a banner, as with the render's outcome.
- Approving a selection. That's still on a whole image, until there are decisions on hunks (`docs/specs/renders.md` → Future). A note can be on one.
- Selecting one hunk out of a group. Lowering `hunkMergeDistance` separates them, and crosscuts offered as one too.
- A way to clear a decision. One can be replaced, and an approval undone, but `RenderBatches.decide` has no way to remove one.
- Finding batches at other commits. `/batches/:id` opens any of them, and `selfie ui <batch>` prints that URL, but nothing lists them: `render_batches` has no index that would serve it without a scan.
- Keeping how someone's looking at the images when the next story's render is from another batch, since each batch's page is its own, and it reads that batch again. The live stories do stay as they were.
- Sorting the list by size of change.
- Refusing a change in the cloud before reading its body. A hosted source refuses `render`, `keep`, and a decision from someone signed out only once the route has read the body, up to `SYNC_LIMITS.jsonBytes`, or about 6 MB for `keep`, and parsed it, which for JSON built to cost the most can take more than a Worker's 128 MB (`docs/specs/sync.rationale.md` → Routes).
