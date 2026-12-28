# RenderBatches

> Status: built — the data layer for batches, comparisons, decisions, and approvals, on local SQLite and D1. `selfie review` calls it (`docs/specs/cli.md`), and so does the review UI (`docs/specs/ui.md`). See `## Future`.
>
> - See `docs/specs/glossary.md` for render, render name, batch, decision, approval, and reference.
> - Owns what a batch holds, how a crash leaves one, render states, decisions, and approvals. `docs/specs/system.md` owns why approvals carry through a push and why environments are part of a name. `docs/specs/store.md` owns image identity, image keys, and the `Sql` rules everything here obeys.

## Render names

Source of truth: `store/src/core/render-batches.ts`; tests in `store/test/render-batches.test.ts`.

A name is two strings: `story` and `environment`.

- **Must treat both as opaque, compared exactly, but for an [environment's kind](#environment-kinds).** They come from the renderer. A render variant that isn't part of the environment goes in the story ID, in one canonical form its caller owns (rationale).
- **Must refuse either being empty or holding NUL.**
- **Must take the environment from the batch, for every render it holds.** Rows hold only the story, so a batch can't mix environments.

### Environment kinds

Source of truth: `environmentKind` in `store/src/core/render-batches.ts`, and `kindOf` there, which is the same rule in SQL.

An environment's kind is its ID without the 16 hex digits after its last `-`, so `container-linux-arm64-` for `container-linux-arm64-ea45f9652bd46061` (`docs/specs/render.md` → Environment). An ID not so made is a kind of its own.

- **Must compare a batch with references, bases, and decisions from any environment of its environment's kind, and never from another kind**, so an upgraded browser or an edited recipe reads as what it changed, and an image it left alone needs no new approval (rationale). Every such query takes its environment from the batch, or is told it.
- **Must record a decision under the environment of the batch it's on, and keep it there in every store**, so a read says which environment each was made in, and a merge or `commitsChangedBy` looks only at the one it's given.
- **Must take a kind from an ID the store may never have seen**, since a pull asks about a new environment before anything is pushed from it.
- **Must find a commit's batches (`batchesAt`), and an earlier batch whose pixels can be reused, only by the exact environment.** A commit's status is the exception, read from its batches of the kind (`batchesOfKindAt`), since a commit has only one (`docs/specs/cloud.md` → Commit status).

## Render batches

Source of truth: `store/src/core/render-batches.ts`; the contract suite is `store/test/contract/render-batches-contract.ts`.

A batch is one recording of a set of renders against one full Git SHA in one environment. A SHA may have any number of batches, and each stays separate. A batch keeps its `id` and times in every store that receives it, and **must refuse with `batch-conflict` a different batch under an ID already held**, one that differs in anything it's told when it begins, since a batch never changes.

| Status | Meaning | Compare | Decide |
|---|---|---|---|
| `recording` | Not finished: still being written, or its writer crashed | Refused | Refused |
| `failed` | Finished, and at least one story failed | Yes | [Decidable rows](#compare) |
| `complete` | Finished, and every story rendered | Yes | [Decidable rows](#compare) |

- **Must be told when it begins whether the working tree was dirty, and which branch HEAD was on, or null if detached**, and may be told any story filter, as `patterns` and the `unmatched` among them, and which batch really rendered its images, as `reusedFromBatch` (`docs/specs/cli.md` → Recording only if necessary). A batch keeps these for good, so nothing about it depends on a file outside the store.
- **Must be told its environment's scale when it begins**, as image pixels per CSS pixel, a positive number that need not be whole. The environment's ID is a hash, and the batch's images hold only pixels, so this is the only place the store or a viewer can read it. It changes no state, comparison, or acceptance, and one of another scale in the [same kind](#environment-kinds) is compared as it is, so every story in it reads as changed. **Must keep one image at its real pixels, and never a copy at another size**: a viewer calculates every size from the image and this.
- **Must treat `reusedFromBatch` as a fact about where the pixels came from, and nothing more.** It changes no state, comparison, or acceptance, and it's an ID, not a reference, since sync may move a batch without the one it names.
- **Must record a story that failed to render as a row with its failure message**, never leave it absent, so only a `recording` batch can lack a story. A message is cut to 2,000 characters.
- **Must record a story that rendered and then failed, such as by its play function throwing, with both its image and its failure**, so what it looked like is there to work out why. It's `failed` like any other, and `failure` is what says a story failed (`docs/specs/cli.md` → What blocks).
- **Must refuse a render whose image isn't stored**, so a row's image is always here. A `CHECK` requires a row to have an image, a failure, or both. Rows hold image keys, and the API only takes and returns image hashes, per `docs/specs/store.md` → Image identity.
- **Must let a batch's newest result for a name replace the older one until it is finished**, and refuse any change after that with `batch-finished`, since decisions and later batches read it. **Must take a render a finished batch already holds exactly, image, failure, and window alike, as no change**, so sending a batch again is safe whenever it lands (`docs/specs/sync.md` → Pushing and pulling). **May set `storybook_key` after that**, since it's only known once a built Storybook is kept, and changes nothing a comparison reads.
- **Must mark a batch finished only in a statement that counts its rows against the number the caller expected.** A batch that never landed fails that count, and the batch stays `recording`.
- **Must refuse to compare a `recording` batch**, since a render it doesn't hold yet would read as removed.
- **Must take the newest of several batches to be the one that started last, and of those that started at once, the one with the greater batch ID, never the one a store was given last**, so every store holding the same batches finds the same one, whatever order a push or a pull brought them in.

### Crashes and retries

- **Must leave only states this table explains, after a failure at any point:**

| Failure | What is left | What to do |
|---|---|---|
| A process crashes while `recording`, at any point | A `recording` batch, stopped for good, holding any part of its renders: on D1 a failed request may be rolled back, and on local SQLite its earlier statements stay | Start a new batch. `batchesAt` keeps listing the old one as `recording` |
| A `recordRenders` call fails, and the process lives | The same, with the batch still usable | Send the same renders again |
| `finishBatch` fails | Each statement is atomic, so the old state or the new | Call it again |
| A `decide` across requests fails | The earlier requests decided | Call it again |

- **Never resume a crashed batch**, since nothing reads back what one holds. A batch received from another store is the exception: `receiveBatch` says how far it got, and its sender has all of it to send again.
- **Must mark every statement idempotent, and keep that true**: each returns the same rows and changes nothing further when resent after a lost response (`docs/specs/store.md` → Adapters). `finishBatch` keeps its first finish time. `decide` overwrites whatever is there, so a resend can undo another writer's change made since the first send (rationale).

## Compare

Source of truth: `compareWithApprovals` and `RenderBatches.compareFromHistory`, `compareReached`, and `compareWithBatch` in `store/src/core/render-batches.ts`.

- **Must compare by image alone: the same hash is the same image.** Pixel diffs belong to `selfie review` (`docs/specs/cli.md` → Review).
- **Must give each render exactly one state**, of which `changed`, `added`, and `removed` are the ones `isDecidable`:

| State | The batch has | Its reference is |
|---|---|---|
| `unchanged` | This image | This image |
| `changed` | This image | Another image |
| `added` | This image | Nothing |
| `failed` | A failure, and maybe an image | Anything |
| `removed` | Nothing | An image |

- **Must list only what isn't `unchanged`, by default, with a count of every `unchanged` render.** `includeUnchanged` lists them all (rationale).
- **`compareWithBatch` must compare with a finished batch in an environment of the batch's [kind](#environment-kinds)**, whose images stand in for the reference, and refuse any other with `no-baseline-batch`. A story that batch left out by a filter reads as `added`. 
- **Must return the decision on exactly the batch's image for that name, or on the story being gone**, whatever the state, so `selfie review` can show what is already approved. `compareFromHistory` takes the decisions from `decisionsAt`, and returns one only if it's no older than the reference's approval ([Approvals](#approvals)).

## Decisions

Source of truth: `RenderBatches.decide` in `store/src/core/render-batches.ts`.

A decision is an approval, or an undo of one, by an actor, at the time it is recorded. An undo leaves the image undecided, and says who undid it. A rejection isn't a decision: it's a note, which nothing here stores (`docs/specs/feedback.md`, rationale).

- **Must match every exact target against the comparison before deciding any.** `exactRows` requires the same story and current hash on a decidable row, and the same reference hash when supplied. A null current hash means a removal and a null reference means an addition. Older callers may omit the reference. The reference is checked at decision time only.
- **Must record a decision against a render's name, an image hash or a removal, and the commit and batch it was made on.** A removal is a decision with no image, stored as an image key of 0, which [no image is ever given](store.md#image-keys). Its batch is held as [any batch ID is](#schema).
- **Must keep one decision per name, hash, and commit, the one most recently recorded.** There is no history of replaced decisions.
- **Must merge decisions for the same name, image hash or removal, and commit by decision time, with an undo winning an equal-time tie, and then the greater batch ID.** When the incoming time, verdict, and batch all match, the stored decision keeps its actor. Replaying a decision changes nothing (rationale).
- **Must use the same merge order to identify commits a sync can change** in `RenderBatches.commitsChangedBy`, against the decisions held before the merge. A concurrent decision can make a refresh redundant.
- **Must order every decision a comparison reads by that same rule, then by the greater commit SHA and image hash**, a total order, so two stores holding the same decisions read them alike, whatever order they were given them in (rationale).
- **Must take an undo only on an approved image, as its caller compares it**, since one on anything else would only say it's still undecided. `takesDecision` is the rule, which `selfie unapprove` and the cloud's decisions route apply; the store records what it's given.
- **Must refuse every decision in a request if any names an image this store doesn't hold**, with `unknown-image`, as a render already must, so a decision can hold the image's key (rationale). Sync sends a batch's images before its decisions (`docs/specs/sync.md` → Pushing and pulling).

## Approvals

Source of truth: `compareWithApprovals` and `RenderBatches.compareFromHistory` in `store/src/core/render-batches.ts`, which is the rule; `reachableCommits` in `cli/src/project.ts`, which is what history reaches. Tests in `store/test/approvals-from-history.test.ts` and `cli/test/approvals.test.ts`.

**A story's reference at a commit is the image of its newest approval that commit's history reaches.** Nothing has to be accepted, promoted, or rendered again on the default branch.

- **May assume a repository only ever merges with merge commits**, never a squash, or a rebase onto its default branch, so that what was approved on a pull request's commits stays in the merged commit's history (rationale).
- **Must reach, from a batch: its commit's ancestors through every parent to the end of known history, and if it's on a branch other than the default, every commit its branch's batches were recorded at, from the earliest author time of the commits that branch has and the default doesn't, up to when this batch started** (rationale). A branch with no commits of its own reaches only its ancestors. A detached batch reaches only its ancestors, and so does every batch in a repository with no default branch (`docs/specs/cli.md` → Git). A commit this clone doesn't have reaches only itself.
- **Must leave Git to the caller.** The store is told which commits are reachable, and runs no Git.
- **Must leave out approvals made on the batch being compared**, or a story would read as unchanged the moment someone approved it, and vanish from its review. Later batches see them, including later ones at the same commit (rationale).
- **Must count an image's decision only if it's no older than the reference's approval**, so a bug that brings back an image approved long ago asks again, and an undo on an older image doesn't stick to a newer reference (rationale).
- **Must let an undo leave the reference alone, unless it replaces the approval of that image at that commit**, which is what undoing an approval is ([Decisions](#decisions)). Otherwise it only says who undid it.
- **Must make a removal a decision like any other.** Once approved, the story has no reference for later batches, and reads as `added` if it comes back.
- **Never read a story that a batch's filter left out as gone.** A comparison lists it as `removed`, and `leftOutByFilter` tells it apart, for `summarizeBatch` (`docs/specs/cli.md` → What blocks) and [Changed since a base](#changed-since-a-base). It takes no decision.
- **Must let a batch recorded on a dirty tree take approvals**, which count from its commit.
- **Must bind the whole commit list as one parameter per page** (rationale). A repeated commit counts once. See [Requests](#requests).

## Approved since a base

Source of truth: `approvedSinceBase`, `RenderBatches.approvedSinceReached`, `compareWithBaseReached`, `baseAmong`, and `approvedSinceFromHistory` in `store/src/core/render-batches.ts`; `approvedSinceOf` in `cli/src/project.ts`.

Once it's approved, a change is what later batches compare with, so they read it as unchanged. This is how they can still show it.

- **Must take a batch's base to be the newest finished batch of the default branch, in an environment of its [kind](#environment-kinds), from a clean tree and of every story, at a commit it reaches other than its own**, newest as [Render batches](#render-batches) says (rationale). A batch that reaches none has no base, and every approval it reaches counts. With no default branch to go by, there's nothing to say. `baseAmong` may be asked for a commit the store has never heard of, which has no batch to leave out, as a remote is when a pull asks for the base of a commit not yet pushed (`docs/specs/sync.md` → Pushing and pulling).
- **Must list each story that doesn't differ now and would by the base's approvals, as those compare it**, so `goldenHash` is what it replaced, with the newest approval's `decision` and the batch it was made on as `approvedIn`. That takes in what's been added, and a removal that's been approved.
- **Must leave out what the batch still lists**, which is for it to decide on, including what was approved on this batch, which stays there as [Approvals](#approvals) says.
- **Must compare a batch with its base's images as `compareWithBatch` does, against the same base**, which `docs/specs/cloud.md` → Commit status uses to tell what a branch changed from what it inherited.
- **Never take a decision on one of these.** `decide` refuses it as it does any unchanged image (`stale-decision`).

## Changed since a base

Source of truth: `changedSinceBase`, `RenderBatches.sinceBaseReached`, and `sinceBaseFromHistory` in `store/src/core/render-batches.ts`; `sinceBaseOf` in `cli/src/project.ts`.

What differs from what's approved isn't what a commit changed: a default branch whose own changes were never approved passes every one of them to each branch from it. This is what a commit's history did change.

- **Must take the same base as [Approved since a base](#approved-since-a-base)**, and with none, list nothing.
- **Must compare with the base's own images, not its approvals**, by `compareWithBatch`, and list what isn't `unchanged`, with `goldenBatchId` the base.
- **Never list a story the batch's filter left out** ([Approvals](#approvals)).
- **Must give each the decision on exactly its image as the batch's comparison with approvals has it, whatever its state there**, and `approvedIn`, the batch whose approval made it the reference, when it reads as unchanged there because it was approved on another batch.
- **Must give a removal approved on another batch, which the comparison with approvals doesn't list, that approval's `decision`, and its batch as `approvedIn`.**
- **Never take a decision of its own.** One on a row here is a decision on the same image as the batch compares it with approvals, which `decide` takes only if that's decidable there.

## Schema

Source of truth: `CREATE_BATCH_TABLES` in `store/src/core/render-batches.ts`, `initStoreSchema` in `store/src/core/store.ts`.

```sql
schema_version(only PK = 1, version, usable_by)
environments(key PK, id UNIQUE)
stories(key PK, id UNIQUE)
commits(key PK, sha_bytes BLOB)
  UNIQUE INDEX commits_by_sha(sha_bytes)
actors(key PK, name UNIQUE)
render_batches(key PK, id BLOB UNIQUE, commit_key → commits.key, environment_key → environments.key, started_at, finished_at, failed_count, dirty, story_filter, reused_from_batch BLOB, scale, viewport_width, viewport_height, branch, storybook_key → built_storybooks.key)
  INDEX batches_by_commit(commit_key, environment_key, started_at)
  INDEX batches_by_branch(branch, environment_key, started_at)
  INDEX finished_batches(started_at, id) WHERE finished_at IS NOT NULL
  INDEX finished_whole_batches(started_at, id) WHERE finished_at IS NOT NULL AND story_filter IS NULL
renders(batch_key → render_batches.key, story_key → stories.key, image_key → images.key, failure, viewport_width, viewport_height)  PK (batch_key, story_key)  WITHOUT ROWID
decisions(environment_key → environments.key, commit_key → commits.key, story_key → stories.key, image_key, undone, decided_at, actor_key → actors.key, batch_uuid BLOB)  PK (environment_key, commit_key, story_key, image_key)  WITHOUT ROWID
  INDEX decisions_by_image(environment_key, story_key, image_key)
commit_parents(commit_key → commits.key, parent_key → commits.key)  PK (commit_key, parent_key)  WITHOUT ROWID
  INDEX commit_parents_by_parent(parent_key, commit_key)
```

- **Must declare every table `STRICT`**, so a value of the wrong type is refused rather than kept (rationale).
- **Must leave out the CLI's local table** (`docs/specs/cli.md` → Recording only if necessary): it's in a local `store.db`, not this schema, and D1 doesn't have it.
- **Must keep the store's schema version in `schema_version`, and check it before setting anything up**, in a request of its own: a store with none of these tables gets this version, `STORE_SCHEMA_VERSION`, and one with some of them and no version is refused with `StoreSchemaError`, with nothing added but an empty `schema_version` (rationale). [Changing the schema](#changing-the-schema) says what one at another version gets.
- **Must then only add missing tables and indexes**, in one request.
- **Must store a Git commit SHA as its 20 SHA-1 bytes or 32 SHA-256 bytes, and exchange it as full lowercase hex.** (rationale)
- **Must store a batch ID as 16 bytes, and exchange it as a lowercase, hyphenated UUID**: a batch's own, the one it reused, and a decision's (rationale).
- **Must declare a foreign key wherever a row's parent is always written first and held here**, as `→` shows above, so a store refuses an orphan instead of holding one (rationale).
- **Never declare one on `decisions.image_key`, `decisions.batch_uuid`, or `reused_from_batch`**, since a key of 0 is a removal, a decision may name a batch this store doesn't hold, and sync may move a batch without the one it was reused from.
- **Must say in `render_batches.viewport_width` and `viewport_height` the window a batch's stories lay out in, in CSS pixels, and in those columns of `renders` only a story's own, if it differs**, both or neither, so a story with neither laid out in its batch's (`docs/specs/render.md` → A story's viewport). They only size a story running live, so a comparison never reads them (rationale). **A batch reusing another's images must hold the same sizes.**
- **Must hold what repeats across a great many rows once, by an integer key, and never let a key leave the store**, as with image keys (rationale). A batch's `id`, a story's ID, a commit's SHA, an environment's ID, an actor's name, and an image's hash are what leave it. **Must give a name its key in the same request, before the first row that uses it.**
- **May list a batch's pages in any order**, and `next` only says where the next one starts. A comparison lists stories by name.
- **Never scan a table:** every statement reaches its rows through one of these keys, and none through an index SQLite builds for itself, which reads the whole table. `store/test/render-batches.test.ts` checks SQLite's query plan for everything a review sends. `finished_batches` and `finished_whole_batches` hold only what `RenderBatches.newestFinished` and `newestFinishedWhole` look for with no branch, so each answer is one index's last entry. `commit_parents_by_parent` is what walks from a commit to those whose history holds it (`docs/specs/cloud.md` → Commit status).

## Changing the schema

Source of truth: `StoreMigration` and `initStoreSchema` in `store/src/core/store.ts`; tests in `store/test/contract/migration-contract.ts`. No migration exists yet, since nothing has changed since version 2.

- **Must bring an older store to this version with its batches and decisions kept, by migrations, each from one version to the next**, run in order whenever a store is opened, and never change one once it's released. A store no migration starts from, which version 1 is, is refused with `StoreSchemaError`.
- **Must run a migration's statements and the change to `schema_version` as one transaction**, through `Sql.transact` (`docs/specs/store.md` → Adapters), so a store is at one version or the next, whatever fails.
- **Must begin each with a statement that fails unless the store is at the version it starts from**, so of two that start together, one runs and the other rolls back, then reads the version again (rationale).
- **Must keep in `usable_by` the oldest version whose code can still use the store**, or null for only its own version's, **and open a newer store that says this code can, adding nothing to it**, so a release's old and new code can both run while it goes out (rationale). Any other newer store is refused. A change that old code can't use takes two releases: one that adds, and a later one that removes.
- **Must remake a table that others refer to by inserting its rows back under its own name**, with `PRAGMA defer_foreign_keys = on` first, and never by renaming a copy, which leaves the foreign keys broken (rationale).
- **Must fit each migration in one request, whatever a store holds.** One that would move too many rows adds the new column alone, with something else filling it a page at a time, and a later migration relies on it.
- **Must test each on a store that the version before it made**, kept as a fixture with every table filled, comparing what `RenderBatches` reads before and after.

## Requests

Source of truth: `store/src/core/render-batches.ts`; `store/test/render-batches.test.ts` measures these at 10,000 renders.

- **Must send at most 400 statements per request, and at most 5,000 rows per page**, so that a batch under about 18,600 renders records in one request (rationale). A request also gives its stories their keys, in a statement per 1,000. A statement holds 49 renders, or 200 decisions, as one JSON parameter.
- **Must page decision reads by commit, story and image key together**, starting strictly after the last row read, even for several decisions at one commit on the same story. This applies to a supplied list of commits and a batch's recorded ancestry. Pages share no transaction (rationale).
- **Must return all matching decisions from `decisionsAt`.** For a hosted comparison, **must keep only the latest eligible reference and the latest decision on the batch's image or removal for each story** as pages arrive. When comparing against the base's approvals, exclude approvals on the batch being compared. For `decisionsForSync`, see `docs/specs/sync.md` → Pushing and pulling.
- **Must run the model's contract against every SQL adapter.** `pnpm test` runs it on local SQLite with both parameter forms, and inside workerd on local D1 through the binding (`docs/specs/store.md` → D1 binding adapter). In `store/`, `pnpm test:d1:render-batches` runs it on real D1 at about 90 requests, and `pnpm test:d1` runs it after the SQL contract (`docs/specs/store.md` → D1 REST adapter).

## Future

### Approvals from history in the cloud

**Scope: approvals-sync** — Approvals work the same in the cloud (`docs/specs/cloud.md` → Without Git or a decoder) and move through `docs/specs/sync.md`. What's left is what's open below.

Open:

- **Squash and rebase merges.** Out of scope for now. Supporting them would need a commit's history to also reach the commits of any pull request merged at one of its ancestors, and a pull request tied to its merge commit when it merges.
- Whether the reference needs a derived table for the cloud. Locally it doesn't (rationale). If it does, that table can always be rebuilt, and is never a source of truth.
- A shallow clone can't walk its history, so CI needs a full clone.
- An approval on a branch with no commits of its own lands on a commit the default branch also has, so it counts there too.

### Decisions on hunks

**Scope: hunks** (`docs/specs/cli.md` → Future) adds a hunk approval beside an [approval of a render](#approvals), and these are different things. A render's approval is the durable judgment, on a story, an image's hash, and a commit. A hunk approval is short-lived work towards one:

- Keyed by the content of both sides of a hunk, never by its position, so a shift doesn't orphan an approval, and a group's distance can't. A new image on either side, or a change to how hunks are found, can ask again, which fails safe.
- Tied, locally, to a branch, a working folder, and a time, as notes are kept for their folder (`docs/specs/feedback.md` → Where notes are kept), so another worktree of the same branch doesn't share them. In the cloud, to a pull request and a time.
- Never crosses a merge or goes to another pull request. Whether the time expires one is open.
- Goes up on a push, and never back down. A push converts a local one to the cloud's key: its branch becomes that branch's pull request, its folder is dropped, and its time stays. Before a pull request exists, it's held on the branch.
- Takes any set of an image's hunks, and approves their union, so a person can undo a split the differ got wrong, with no special case for one hunk or for all of them. Each stands on its own, so if a later push changes one of them, only that one asks again.
- Approving every hunk of an image records a render's approval on that image's hash, at the commit of the batch being looked at, which is what everything else reads. A hunk approval never counts on its own.

### Storing only what changed

Every batch writes every row. At 10,000 renders a batch and an assumed 100 batches a day, that is 30 million rows a month: about $30 a month in writes and about 1.37 GB a month in storage, which reaches D1's limit of 10 GB per database in about 220 days (rationale). Storing only what changed from a parent batch fixes both, and it adds a parent pointer and read-through complexity to every query. It can wait, along with retention below, until a project gets close.

### Open questions

- **Retention.** Every batch keeps its rows, and nothing deletes one. Deleting needs to keep what approvals' batches a reference links to, and `docs/specs/store.md` → Image keys forbids reusing a key, so `render_batches` would need a rule of its own.
