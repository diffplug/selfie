# Sync

> Status: built, and mounted by the Worker at `app.selfie.dev` (`docs/specs/cloud.md`). `selfie push` runs against it from CI. See `## Future`.
>
> - Owns moving batches, images, and decisions between stores, and the routes and commands that do it. `docs/specs/renders.md` owns what each store does with them, `docs/specs/access.md` who may ask, and `docs/specs/system.md` where cloud data lives.

## What can disagree

| Data | Across stores | Rule |
|---|---|---|
| Images | Named by hash, so never, unless a client [lied or broke](#what-a-store-takes) | Send what's missing |
| Derived blobs | Named by both hashes and a tag, which changes whenever they could differ, so never, unless a client lied or broke | Send what's missing |
| Finished batches | Keep their ID, and never change, so never | Send what's missing |
| Decisions | One per name, hash, and commit, so yes | Latest wins (`docs/specs/renders.md` → Decisions) |

## Routes

Source of truth: `ui/src/server/sync.ts`, exported as `selfie-ui/sync`, and `ui/src/shared/sync-api.ts`, as `selfie-ui/sync-api`, for what crosses the wire; tests in `cli/test/sync-routes.test.ts`, on a real store with a stand-in for GitHub, and `ui/test/workerd/sync.workerd.test.ts`, inside workerd.

To mount under `/api`. `GET /repositories/:owner/:name` finds a repository's project. The rest are under `/projects/:project`, where `:project` is the repository's numeric ID (`docs/specs/access.md` → GitHub App). Every one is JSON but an image's bytes.

| Route | Does | Needs |
|---|---|---|
| `GET /` | What the token may do here: `{ view, upload, decide }` | Any |
| `PUT /batches/:id` | Starts holding a batch, and answers how far it got | Upload |
| `POST /images/missing` | `{ hashes }`, at most 500, answers `{ missing }` | Upload |
| `PUT /images/:hash` | Stores the image's bytes as the sender's store holds them | Upload |
| `GET /images/:hash` | The stored bytes | View |
| `POST /batches/:id/renders` | `{ renders }`, at most 1,000 | Upload |
| `POST /batches/:id/finish` | `{ count, finishedAt }` | Upload |
| `POST /batches/:id/status` | Says what this batch's commit reads as, where people look (`docs/specs/cloud.md` → Commit status) | Upload |
| `POST /commits` | `{ commits }`, at most 1,000, each `{ sha, parents }`, so a server with no Git knows what a commit reaches | Upload |
| `GET /storybooks/:hash` | `{ kept }` | Upload |
| `POST /storybooks/files/missing` | `{ hashes }`, at most 500, answers `{ missing }` | Upload |
| `PUT /storybooks/files/:hash` | A file's bytes, gzipped, with `Content-Encoding: gzip`, which must hash to that once decompressed | Upload |
| `PUT /storybooks/:hash` | `{ files }`, at most 100,000, each `{ path, fileHash }`, once all are here, or `missing-files` | Upload |
| `POST /batches/:id/storybook` | `{ build }`, which built Storybook rendered this batch | Upload |
| `GET /batches/:id/derived/needed?tag=&after=` | `{ pairs, next }`, each pair `{ current, golden }`: the changed pairs with no derived blob under that tag here, including those of what's been approved since its base (`docs/specs/renders.md` → Approved since a base) and of what's changed since it (`docs/specs/renders.md` → Changed since a base), a page at a time; `next` is the next page's `after`, or null after the last | Upload |
| `PUT /derived/:current/:golden/:tag` | Keeps the body as a derived blob (`docs/specs/store.md` → Derived blobs), as sent, at most `SYNC_LIMITS.derivedBytes`, 64 KiB | Upload |
| `POST /decisions` | `{ environment, decisions }`, at most 1,000, each with its `gitSha` and `batchId`, and a null `imageHash` for a removal. See `docs/specs/cloud.md` → Commit status | Decide |
| `POST /decisions/reached` | `{ environment, commits }`, at most 1,000, answers `{ decisions }`: what counts of those made at them in any environment of that kind (`docs/specs/renders.md` → Environment kinds), each with its `environment`, `gitSha` and `batchId` | View |
| `POST /batches/base` | `{ environment, branch, gitSha, commits, anyOfKind }`, at most 1,000 commits, answers `{ batch }`: the newest finished batch of `branch` in an environment of that kind, or without `anyOfKind: true` in that very one, since a CLI from before 0.6.0 refuses any other, from a clean tree and of every story, at any of `commits` other than `gitSha`, which it may never have heard of, or null (`docs/specs/renders.md` → Approved since a base) | View |
| `GET /batches/:id/renders?after=` | A finished batch, and its renders, `{ batch, renders, next }`, at most 1,000 to a page, each `{ story, imageHash, failure, viewport }` as it was sent; `next` is the next page's `after`, or null after the last | View |

| Status | Code | When |
|---|---|---|
| 400 | `bad-request`, `bad-image` | It can't be understood, or isn't in a form a store keeps |
| 403 | `not-allowed` | The token can do something here, but not this |
| 403 | `uploads-paused` | The project is over its limits, or its uploads are paused (`docs/specs/cloud.md` → Limits) |
| 404 | `not-found`, `unknown-batch`, `unknown-image` | The project can't be seen, or doesn't hold that |
| 409 | `batch-dirty`, `commit-not-pushed`, and `BatchError`'s other codes | The request can't apply to the data as it stands |
| 413 | `image-too-large`, `file-too-large`, `derived-too-large`, `body-too-large` | It's more than the server takes |

- **Must answer 404, identical to a project that doesn't exist, to anyone who can do nothing there, before reading anything else about the request, and 403 to anyone who can do something, but not this** (`docs/specs/access.md` → Who can do what).
- **Must read no more of a body than its route takes, refusing it unread where its length says it's more, and otherwise as soon as it has sent more**, so a request can't cost more than its route allows before it's judged (rationale). A JSON body takes at most `SYNC_LIMITS.hashesBytes`, 128 KiB, where it holds nothing longer than a hash or a commit's SHA, and `SYNC_LIMITS.jsonBytes`, 16 MiB, otherwise, and is refused with `body-too-large`.
- **Must answer `bad-request` with an error's own message only where it's a `Refusal` or the store's `InputError`**, which say only what the sender gave. Any other error is the server's own, and is 500.
- **Must take who's asking only from a bearer token**, never a cookie, so another site's page can't make these requests on someone's behalf.
- **Must keep what decides access, and whether GitHub has a commit, behind a seam the routes are given**, so they run on any platform, and are tested without GitHub.
- **Never ask blob storage about more in one request than a number the route fixes**, since one invocation of a Worker may make only so many requests (rationale). Whether an image or a built Storybook's file is here comes from SQL (`docs/specs/store.md` → Storage, Built Storybooks). `derived/needed` checks at most 500 pairs to a page, so a page may hold fewer pairs than that, or none, and still have a `next`.

### What a store takes

- **Must refuse a batch from a dirty tree, and a batch whose commit GitHub doesn't have, with `commit-not-pushed`, when the batch is first sent, and before any of its images**, so a forgotten `git push` costs nothing, and nothing from an unpushed commit is ever stored, since anyone can view a public repository's images (rationale). That a batch is clean is only what its client says, so this holds for honest clients.
- **Must take an image through `ReceivingStore.receiveImage`, and never decode it**, since anyone who can upload can already approve (rationale). It answers `bad-image` for a file that isn't in a form a store keeps. A corrupt body, or one holding another picture, gets through (`docs/specs/store.md` → Image identity), and stays until [something can replace it](#not-yet).
- **Must refuse an image larger than the server takes**, with `image-too-large`.
- **Must keep a derived blob as it's sent, and never parse it, checking only its two hashes, its tag's shape, and that it's at most 64 KiB, refusing a larger one with `derived-too-large`**, so a record's reader is all that needs to know its shape (rationale).
- **Must take a built Storybook's file only gzipped, and check its hash while decompressing it, never holding what it decompresses**, refusing with `file-too-large` once that passes what the server takes, so a small body can't make it do unbounded work (rationale). What was sent is kept as it came (`docs/specs/store.md` → Built Storybooks).
- **Must take a decision only from someone who may decide, so a CI upload carries none**, and record a new one's author as whoever is pushing, as the server knows them, not what the client says (rationale). A decision the server already holds keeps its author. `docs/specs/renders.md` → Decisions says stores agree on the verdict, which the author need not match.
- **Must not let a received decision's time, or a batch's, be later than the server's clock**, so a wrong clock can't win every later disagreement, or post-date a batch. Sending a batch again keeps the time it was first given.

Reserved: a fork's render pass must not upload through this (`docs/specs/access.md` → Open questions).

## Pushing and pulling

Source of truth: `cli/src/sync.ts`; tests in `cli/test/sync.test.ts`, between two machines on real Git and a store standing in for the cloud's.

- **Must try a request up to three times if the server can't be reached, its answer stops partway, or it answers 429 or 5xx**, since every step is safe to send again.
- **Must wait before trying again at least as long as an answer's `Retry-After` asks in whole seconds, up to 30 s, and fail at once with `remote-failed`, saying how long it asked, on one asking longer**, never waiting out a block (rationale).
- **Must fail with `remote-unreachable` on a server it still can't reach, saying why as the network gives it, and with `remote-failed`, naming the status, on a refusal not in the shape of `SyncError`**, as a gateway in front of the remote can answer.
- **Must push one batch at a time, in this order: the batch, what its commit reaches, its built Storybook if it's kept, its images, its renders, finishing it, its decisions, saying its status, and the records the remote asks for**, so that a refused batch costs nothing, and nothing refers to what hasn't arrived.
- **Must push a batch without its built Storybook when the remote refuses one of its files with `file-too-large`, never failing the push, and say `storybook: false`**, since nothing else of a batch needs it (rationale).
- **Must send each record the remote asks for, by `derived/needed?tag=diff-1`, reusing one this store keeps, and keeping here one it works out** (`docs/specs/system.md` → A pair's record). It skips one larger than the remote takes, which a reader works out for itself.
- **Must ask `derived/needed` for every page, and take an answer with no `next` as the last**, since a remote from before pages answers with every pair at once.
- **Must take `not-found` from `derived/needed` as a remote that keeps no records, and send it none, never failing the push**, since a remote from before records answers so (rationale).
- **Must make every step safe to send again**, so a push or pull that dies is finished by running it again, with nothing to clean up. A partly received batch stays `recording`, which nothing can compare.
- **Must fetch a missing image for `selfie image` only with an explicit `--remote`**, through the same project lookup, image route, credentials and hash check as a pull. A local hit needs no request. This command fetches no batches or decisions.
- **Must send only the images the receiver lacks, and pull only those this store lacks, decoding each to check it's the image its hash names**, and stop with `corrupt-image` naming it if it isn't, leaving what's stored here as it was. A sender's check is the last that image gets, and a puller's is the only one that finds what another client sent wrongly.
- **Must carry `reusedFromBatch`**, for `trust`. It may name a batch never pushed.
- **Must send what its commit reaches, by the same rule as a pull, that's on the batch's own images or a story being gone, each with the commit it counts from**, which are the ones that carry through a push (`docs/specs/system.md` → Approvals), since the remote may hold no other image.
- **Must ask first what the token may do, and skip what it can't, saying so**, so that CI isn't refused after uploading everything.
- **Must pull what a commit reaches by sending its ancestors, not by the remote's graph**, so a commit that hasn't been pushed yet can still read what its history approved.
- **Must page a push's graph and a pull's commit lists through the entire history Git provides**, with at most 1,000 commits per request. A pull reduces the combined decisions by the same rule as each page before fetching images. It checks each base against its own page and takes only the newest across all pages, by start time then batch ID.
- **Must have `decisionsForSync` apply the same cutoff across all database pages as `decisionsThatCount` on the full history**, both when sending approvals and when answering a pull. Database pages follow `docs/specs/renders.md` → Requests.
- **Must answer a pull with only what can change what a story reads as: each story's decisions, newest first, back through its newest approval of another batch or image than its newest approval's**, and fetch only their images, so a long history doesn't mean fetching every image it ever approved (rationale).
- **Must send and merge each decision under the environment it was made in**, so a push asks once for each. One a server gives with no `environment`, as one from before 0.6.0 does, was made in the one asked about. **Must refuse a decision or base from an environment of another kind**, with `remote-failed`.
- **Must merge what's pulled**, so a later decision here stands (`docs/specs/renders.md` → Decisions).
- **Must pull, after the decisions, the commit's base on the default branch, as this store names that branch (`docs/specs/cli.md` → Git), by the same ancestors, never at the commit itself**, so a branch can be told apart from a default branch nobody renders here (`docs/specs/renders.md` → Approved since a base) (rationale).
- **Must take a batch named by its ID the same way, and then pull its commit, in its environment, as a pull of that commit would, if this clone has the commit**, so `selfie review <batch>` here reads what CI rendered as the cloud does, and exports its images. A rejection copied from the cloud names its batch for this (`docs/specs/feedback.md` → In the cloud).
- **Must record a pulled batch under its own ID, with its facts, its renders, and the time it finished, as the remote received it, and fetch nothing of it if it's here already finished**, so it reads as any batch here does, and pulling it again is free. Its images come before it, so one that isn't what its hash names leaves no batch. Its built Storybook doesn't come ([Not yet](#not-yet)).

## Commands

| Command | Prints | Exits |
|---|---|---|
| `selfie push [<batch>] [--remote <url>] [--native]` | `batchId`, `images: { sent, alreadyThere }`, `decisions`, null if the token can't decide, `storybook`, whether its built Storybook is there to open, and `diffs`, how many pairs it sent a record of | 0 if it all went, 2 if it couldn't run |
| `selfie pull [<commit> \| <batch>] [--remote <url>] [--native]` | `sha`, `environment`, `images: { received, alreadyHere }`, `decisions`, and `base: { batchId, gitSha, images: { received, alreadyHere } }`, null if there's none to take. Given a batch, `batch: { batchId, gitSha, environment, images: { received, alreadyHere } }` too, and its commit is `sha` | 0 if it all came, whether or not there was anything to take, 2 if it couldn't run |

A push defaults to the newest finished batch from a clean tree at HEAD. A pull defaults to HEAD, and the base it takes is never at the commit pulled, so a push that follows doesn't send it.

- **Must find a repository's project from its GitHub origin**, by the owner and name there, sent in lowercase, and use the numeric ID the server answers (`docs/specs/access.md` → GitHub App).
- **Must take the remote's address only from `--remote` or `SELFIE_REMOTE`, and the token only from `SELFIE_TOKEN`, or the GitHub Actions job it runs in (`docs/specs/access.md` → CI uploads), never from `selfie.config.json`**, since a checkout must not be able to send someone's token to another server (`docs/specs/cli.md` → Commands). Signing in replaces the token with **Scope: github-access**.
- **Must refuse a remote that isn't https, unless it's this machine, as `localhost` or a loopback address**, since a token goes to it.
- **Must take a remote as an address alone, path and all, and refuse one with a user, password, query, or fragment with `bad-remote`**, since every route goes after it.
- **Must reach an https remote only under the post-quantum key exchange `X25519MLKEM768`, over TLS 1.3**, since a token goes to it (rationale). **Must fail with `node-not-post-quantum` on a Node that can't do it, before anything else, and with `remote-not-post-quantum`, never trying again, on a server that won't**, or a proxy that inspects TLS, including one that speaks only TLS 1.2.
- **Never follow a redirect. Must fail with `remote-moved`, naming the origin it points to, or the path if it's the remote's own origin, never trying again**, since a token goes only to the remote named (rationale).

## Future

`docs/specs/cloud.md` mounts the routes. **Scope: github-access** will answer the seam from GitHub, both defined in `docs/specs/system.md` → Build order.

### At scale

A project's first push is the expensive one. Each new image takes one upload and one D1 request, so 10,000 new images are about 10,000 requests, or about 42 minutes of the shared limit of 1,200 per 5 minutes (`docs/specs/store.md` → D1 REST adapter), by calculation and not measurement. Before a real project pushes, **Scope: cloud-deploy** needs to pace uploads, or add them another way than through that limit.

### Not yet

- Replacing an image the cloud holds wrongly. Today a pull of it fails, naming it, every time, and a browser shows it as it is. A repair needs someone with write access, and a client that decodes.
- Decisions on hunks (`docs/specs/renders.md` → Future), which add their own table, and travel the same way.
- Notes (**Scope: remote-notes**, `docs/specs/feedback.md`).
- Pulling a batch's built Storybook, for a story's reference to link to it locally. A pull brings decisions, their images, and a commit's base with its declared sizes, but no built Storybook, so a pulled reference shows no live story here.
- Pulling the decisions the base itself reaches. A pull brings each story's decisions the commit reaches back through its newest approval of another batch or image, so where a branch has approved two different batches or images of a story since its base, the approval the base read it by may not come, and the base reads that story here as added.
- Moving the routes out of `selfie-ui`, with `app.ts`, once **Scope: cloud-deploy** needs them without a build of the page.
