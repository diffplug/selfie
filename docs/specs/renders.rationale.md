# RenderBatches — Rationale

> Informative companion to [renders.md](renders.md): the evidence behind its rules, keyed by that spec's headings. Nothing here is normative.

## Render names

**No separate settings.** Nothing produces render settings outside the environment today: the renderer's viewport and scale are in it. A caller with a variant can put it in the opaque story ID, so a column would only add a parameter per row and a second cursor field. No store holds this data yet, so this was the cheap time to drop it, and adding one later would need a migration.

**The environment is on the batch, not each row.** It makes a mixed-environment batch impossible to store. Decisions keep the environment in their key, since they outlive any batch.

**Comparing within a kind.** Until 2026-12 nothing was compared across environments, so changing one started over. In [#307](https://github.com/diffplug/selfie/pull/307), which moved Playwright from 1.63.0 to 1.66.1, all 202 stories read as added. Against the batch at the commit it forked from, 197 had identical images, 3 differed by 23 pixels of at most 2 levels, in two crosscuts, and 2 differed more. Approving 202 additions hides those 5, and comparing them shows only those 5. Kinds stay apart because text differs on nearly every story between a container and a native macOS runner, and on about half between arm64 and x86-64 ([system.rationale.md](system.rationale.md) → Rendering environments), so a `--native` review would read as all changed. The newest approval wins whichever environment it's from, rather than the batch's own first, so a story changed since an upgrade is never compared with what came before that change.

**One approval in two environments.** A CLI from before a decision said its environment merges all it pulls under the one it asked about, and may push it back so. `decisionsThatCount` counts such a pair once, or the cutoff at the second approval would drop the reference of the batch that approval was made on.

**Names as integers.** Measured on local SQLite, 2026-11, with 10,000 stories: a render went from 60 bytes to 21, and across 499,800 decisions from 20,000 clicks over 20,000 commits, a decision went from 479 bytes to about 87, with reading those at the newest 1,000 commits going from 54 ms to about 38. Each write costs a statement that gives its names keys, which writes nothing for a name already held, and each read joins them back. Real D1 hasn't run these numbers.

## Render batches

**A count, not trust.** Batches aren't atomic, so "the caller reached the last line" doesn't prove the rows landed. `finishBatch` compares a count taken in the same statement. Reading those rows costs one read each, once per batch.

**Resolving images by hash in the statement.** Taking a hash rather than a key costs one read per row, but no caller holds a key, and a render can't name an image that isn't stored. A statement returning fewer rows than it was sent is how a missing image or a finished batch shows, with no extra request unless something is wrong.

**A new batch after a crash.** Skipping what already landed would need a way to read a recording batch back, for a case that only follows a crash. The cost is rendering again, and a crashed batch's rows stay, unused.

**What a resend can overwrite.** `decide` has no ordering rule, so a statement resent after a lost response could overwrite another writer's change made in between. The adapter resends within seconds, and on one machine there is rarely another writer. A cloud store with several writers would have this gap.

**A batch's facts in columns.** `selfie review` first kept whether a tree was dirty, its baseline, and its play errors in a file beside the exported images. Pruning that file lost them, so a UI, or anyone else, wasn't bound by it. They became columns while no store held this data, which is why this table could still change: see `docs/specs/store.md` → Open questions for the next time.

**Not yet run on real D1.** The three new columns on `render_batches`, and the longest statement of failures are in the contract suite, and pass on local SQLite through the same `Sql` limits. The batch on real D1 wasn't made when they went in, so their fit there is unproven, and the suite's size of about 90 requests is counted from the code rather than measured. A statement of 49 failures at their 2,000 characters binds about 100 KB, which is the case to watch.

**Windows in columns.** The image's size can't say what window a story laid out in, since a full-page image may be taller or wider than its window, and neither can the environment's ID, which is a hash. On the batch beside `scale`, since it's the same kind of fact. A story's own on its render, empty for nearly every row, so sync and reuse carry it with the row. This costs 2 bytes a row and replaced two tables that didn't sync, and left a cloud batch unable to size a live story.

**A filter as a fact.** Whether an approved story is really gone or only outside the batch's filter needs the patterns, so they're kept too. What's unmatched is kept alongside them, since a comparison lists too little to work it out.

## Compare

**Refusing a missing baseline.** Reporting everything as added would look like a first batch, and hide a wrong SHA.

**Only differences by default.** A mostly unchanged compare fell from 3 requests and 2.9 MB of responses to 1 request and 56 KB, with 250 differences listed, or about 220 bytes each. Rows read barely moved, from 70,015 to 60,213, since finding differences still reads both sides and the count reads them again. That costs about $0.00006 at D1's listed $0.001 per million rows.

## Decisions

**No table of clicks.** Approving 500 stories makes 500 decisions with one verdict, time, actor, and batch, so those could be held once. Measured with the numbers above, that takes a decision from about 87 bytes to about 48, which on that whole history is 20 MB, or about 2 cents a month, for a table, a unique key, a join on every read, and rows left behind when a decision is replaced. A decision's batch stays an ID, since it can name a batch that never came here.

**By commit first.** History is read a commit at a time, so the primary key makes that a range, and the index that remains is the one for finding a decision on an image.

**Refusing a decision on an image that isn't here.** A decision used to hold its image's hash, so it could arrive first. Holding the key means the image must be here, and nothing lost by that: sync sends a batch's images, then its renders, then decisions on those same images.

**A rejection isn't a decision.** Kept as a decision, a rejection said no, but not what's wrong, and what's wrong is what the agent making the change needs to hear. Now a rejection is a note, which says that on the image itself (`docs/specs/feedback.md`). As a decision, it also turned the commit red, and stuck to that image on every later batch, so nobody gained from recording it. What was left of it that anyone used was undoing an approval, which an undo still is. It's kept as a decision, not a deleted row, so it reaches every store the approval did, and a later sync can't bring the approval back.

**Keeping no history.** A log of every decision would merge cleanly, but nothing in `selfie review` or the review UI reads one.

**Merging equal timestamps.** An undo wins a tie with an approval so both stores report the same verdict. Later decisions still let someone change their mind, though clocks on different machines can put close decisions in the wrong order. Sync attributes an incoming decision to the authenticated writer, so the actor cannot break a tie consistently. Without more to compare, two approvals at the same time left different batch IDs at different stores, which matters because a batch excludes its own approval when choosing its reference, and two reached approvals for different images could tie, so that reversing the supplied commit order in a local fixture changed the same render from unchanged to changed. So the batch ID breaks a tie that time and verdict leave, and then, for decisions read together, the commit and the image: values every store holds alike, unlike its own keys. Which one wins doesn't matter, only that it's always the same one.

**Size of the batch ID.** A decision can arrive before its batch, so it needs a portable ID. Storing the UUID bytes saves 20 bytes of payload each time a batch ID repeats. On local SQLite 3.54.1, a compacted fixture with 20,000 SHA-1 commits and ten decisions per commit used 15.32 MB with text UUIDs and 11.20 MB with 16-byte UUIDs. Only the decision's batch ID representation varied. This measures storage. The cost of returning UUID text on reads is still open.

## Approvals

**History, not a promoted set.** Asking someone to accept a batch on a clean default branch made them render again after a merge, to end up with what they'd already approved. Working it out from history asks nothing at a merge, since a batch there finds the approvals its branch brought.

**Only merge commits.** A squash or a rebase onto the default branch leaves a pull request's commits out of the merged commit's history, and so its approvals, unless something ties them together, which is a whole table and a webhook. Every repository here only merges with merge commits, so that waits until one doesn't.

**Up to the batch asking.** A batch looked at again later shouldn't change what it reads as because of work done since, or an earlier batch on a branch would compare with a later commit's approvals.

**Author time as a branch's start.** A branch name can be reused, so its old batches mustn't count forever, and the merge-base can't bound them, since a rebase moves it past the batches it's meant to find. A rebase keeps author times, so the earliest among the branch's own commits holds still. An older commit merged in only widens the window, on the same branch name. With no default branch, no commits are a branch's own, and counting from the first commit would let every batch ever made on that name count, so a batch reaches only its ancestors, and a rebased branch asks for its approvals again.

**Leaving out a batch's own approvals.** A story approved on a batch still has to be listed there, approved, or a person going through a review sees rows vanish as they decide, and can't see what they approved.

**Newer than the reference.** This replaces a name and hash holding forever, whose cost was that A → B → A showed the second A as approved. Now it asks, since B was the last thing anyone said was right.

**One parameter however long the history.** `json_each` takes 1,000 commits as one bound parameter, where an `IN` list would take a request per 99.

**No derived table, locally.** Measured on local SQLite at Dormouse's 568 stories, reaching 1,000 commits: reading 11,360 decisions takes about 0.4 s, 113,600 about 1.7 s, and 568,000 about 4 s. Those have every story approved at every commit, which is much worse than a commit that changes a few stories. A compare reads them once, and an approval twice.

## Approved since a base

**Why a batch of the default branch.** It's what a merge commit's first parent and a branch's starting point have in common, and it needs no parent order, which `commit_parents` doesn't keep, and no merge base, which a store with no Git can't ask for. The default branch filter is what keeps a branch's own batches from being the base, so all a branch approved stays in the list of each of its later commits, and of its merge. Once a batch of the default branch has it, later batches take that as their base, and stop listing it, so a merge shows only what it brought. If a run renders an old commit again, it's the newest by when it started, and the list reaches further back than it needs to, which only shows more.

**Why only a clean batch of every story.** A base's images stand for all that its commit shows. A batch from a dirty tree shows work that's in no commit, so with it as the base, the commit that then holds that work reads as changing nothing. A filtered batch lacks the stories it left out, so with it as the base, each of them reads as added. So the base is the newest batch that is neither, at an older commit if need be, which only shows more.

**Why not keep what an approval replaced.** It'd need a schema change, and existing decisions wouldn't have it, while this reads what's already there, and works on every batch already recorded.

**Why a list of its own, and not more rows.** A batch's `rows` are what it blocks on and what can be decided, so these would need leaving out everywhere those are used. Most of the time nobody opens them.

## Changed since a base

**Why the base's images, and not its approvals.** On 2026-11-12, diffplug/selfie's pull requests #70, #71, and #72 each listed 21 changed and 11 added, waiting for approval, and each changed no image at all from its base: all 32 were changes on `main` nobody had approved, which every branch from it inherits. Compared with what's approved, a branch's own change and an inherited one look the same. Compared with what its base rendered, only what the branch did is left. [Approved since a base](#approved-since-a-base) compares with the base's approvals, which are the same images only when the base has nothing undecided.

**Why the same base.** So the two lists are of the same span of history, and a store with no Git finds it the same way.

## Schema

**Commit digests.** A SHA-1 takes 20 bytes and a SHA-256 takes 32. Git and sync already supply lowercase hex. Converting the incoming value with `unhex` lets SQLite seek directly on the indexed BLOB. For 20,000 SHA-1 commits, the compacted table and unique index used 1.95 MB with hex text, 1.43 MB with unpadded Base64, and 1.15 MB with raw bytes. Batched inserts from hex took 9.4, 10.7, and 9.6 ms respectively on local SQLite. These figures cover commit identities only.

**Commit keys.** Parent edges repeat two keys, and batches and decisions also carry a commit key in their rows and indexes. In a separate fixture using hex digests, 20,000 commits, one batch and ten decisions per commit, and 19,999 parent edges, SQLite-assigned integer keys used 18.29 MB across the database. Using 53-bit digest prefixes with a full-hash check and no text index used 20.55 MB. Writing the referencing rows took 393 ms with assigned keys and 844 ms with prefixes (five-run local medians). Ancestry walks already compare integer keys.

**Composite primary keys.** A render page walks the stories of one batch, and a history lookup walks the decisions of one environment and commit. `WITHOUT ROWID` stores the rows in those primary-key trees, so a range scan can retrieve the row contents directly. The reverse index on `commit_parents` serves a different walk, from a commit to the descendants whose statuses may need updating.

**Batch IDs as bytes.** A decision's batch is smaller as bytes ([Size of the batch ID](#decisions)). A batch's own ID is in `render_batches` and again in its unique index, so it's held the same way, and one ID has one form wherever the store keeps it.

**A schema version, from the start.** Without one, a store set up by an older Selfie was found only by a statement failing on a column it lacked, which says nothing of what to do, and finds nothing if the change was to a column's type. D1 refuses `PRAGMA user_version`, so the version is a one-row table. A store that already had tables when versions came in can't be told apart from a damaged one, so it counts as older, which every store then was. The check is a request before setup's, since a request that fails partway would have set up some tables first.

**Strict tables.** SQLite otherwise keeps a value of any type in any column, so a hex SHA bound where bytes were meant, or a time sent as text, would be stored and then match nothing. `STRICT` can't be added to a table that exists, only by rebuilding it, so every table has it from the start. It ran in the workerd tests, on D1's engine.

**Foreign keys, before there's data.** Nothing in the store deletes yet, and every write already goes through a path that writes parents first, so these catch only bugs for now. What they're for is retention: once a batch can be deleted, they're what stop one going while something points at it. SQLite can't add a foreign key to an existing table, so waiting would mean rebuilding tables in a migration, where today it's an edit to their `CREATE` statements. Inserting 10,000 renders took 9 ms with checks and 8 ms without, in one local run. They haven't run on real D1, only on its engine in the Worker tests.

## Requests

**Measured on real D1, 2026-11**, from one Mac over the REST API at 10,000 renders, with the sizes in the spec, against what was then `compareBatch`, the same SQL as `compareWithBatch`, of a batch with 100 changed, 50 failed, 50 added, 50 removed, and 9,800 unchanged:

| Operation | Time | Requests | Rows read | Rows written | Response |
|---|---|---|---|---|---|
| `beginBatch` | 105 ms | 1 | 0 | 3 | 360 B |
| `recordRenders` | 748 ms | 1 | 40,205 | 10,000 | 204 KB |
| `finishBatch` | 128 ms | 1 | 10,006 | 1 | 555 B |
| `decide` | 560 ms | 1 | 0 | 10,000 | 65 KB |
| `compareBatch` | 92 ms | 1 | 60,213 | 0 | 56 KB |

D1's docs say a database runs one query at a time, so a batch this size holds up others for as long as it runs. No test measured concurrent load.

**Statement size.** A record statement holds 49 renders as one JSON parameter, which is what the 100 bound parameters allowed when each took a story and either a hash or a failure, which established the batch size. Each image hash now also carries its integer prefix. JSON can also say null, which a bound parameter here can't, and its SQL is one constant string. At its worst, 49 failures at 2,000 characters, the parameter is about 100 KB of ASCII, and hasn't run on real D1.

**Finding a decision by its image.** A decision's primary key starts with its commit, so a lookup by story and image needs `decisions_by_image`. With no statistics SQLite picks the primary key anyway, by environment alone, and calling that a `SEARCH` hides it from a check for scans. At 100,000 decisions a page of 500 renders took 2,080 ms that way and 0.8 ms with the index named, in one local run, and 0.7 ms at 499,800. `ANALYZE` also fixes the plan, but nothing runs it. Real D1 hasn't run `INDEXED BY`, so its plan there is unproven.

**Picking the newest decision once.** The newest is picked by one ordered subquery for each render, then joined by its primary key. Checking each decision against every other on its image cost 69 ms for one changed render with 1,000 decisions on it. On 5,000 changed renders with about 10 decisions each, a page took 28 ms instead of 107 in one environment and 53 ms instead of 267 across 30 of a kind (local SQLite, best of 3). Equal-time ordering across stores is a separate question ([Decisions](#decisions)).

**The base, by environment first.** `batches_by_branch` ends at an environment's newest batch, so the newest in each environment of the kind is found first, and then the newest of those. Asking for them all at once sorts every batch the branch ever had: 1.0 ms against 0.3 at 1,000 batches, and more rows read on D1 for as long as a project lives.

**Request size.** Before image lookups included their prefixes, a 10,000 render batch measured 205 statements and 1.27 MB with 30 character story IDs, against the store's 2,000 statement batch (`store.rationale.md` → D1 REST adapter). 400 statements is a judgment call inside what was measured. A failure-heavy request grows with the 2,000 character limit, and at its worst, 400 statements of 49 failures at that length, would be about 39 MB. That size was not tested.

**Page size.** Pages of 5,000 rows, at about 290 bytes a row and 1.44 MB a page, returned without trouble. Cloudflare caps a query result at 50 MB. In a local fixture, 5,000 stories approved at 70 commits produced 350,000 decisions with 66.1 MB of string values alone. Only 10,000 decisions survived the sync cutoff. In a local SQLite run of that shape with one image and a 96 MiB Node heap limit, both sync and comparison read 70 full pages and an empty last one. The largest page serialized to 1,538,894 bytes. This bounds row count only. A page of unusually long names can still be large, and each later page asks again what commits the batch reaches. [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)

**Schema on D1.** `WITHOUT ROWID`, `UPDATE ... FROM`, `WITH ... INSERT`, and `RETURNING` from an upsert all ran on real D1.

## Storing only what changed

**The numbers.** 10,000 rows × 100 batches × 30 days is 30 million rows a month. The 100 batches a day is an assumption, not a measurement.

- **Writes.** D1 lists $1.00 per million rows written, so about $30 a month. It also lists the first 50 million a month as included on the paid plan, so a project this size alone pays nothing until others use up that allowance.
- **Storage.** About 1.37 GB a month assumes about 46 bytes a row. Local SQLite measured 39 bytes a row by file growth with 30 character story IDs, which would be 1.17 GB a month and about 256 days to the limit. D1's own overhead was not measured.
- **The limit.** D1's docs list 10 GB per database on the paid plan and 500 MB on the free plan, as checked 2026-11. On the free plan this rate reaches the limit in about 11 days.

## Changing the schema

**A first statement that fails.** The interface has no transactions to read a version in and then act on it, only a request that's one transaction. A row that breaks `schema_version`'s own `CHECK`, inserted only when the version isn't the expected one, ends the whole request.

**Rows back under the same name.** Dropping a table deletes its rows, and each that another table refers to is a broken foreign key, held until the transaction ends. Inserting its row again settles it, and renaming a table that already has the row doesn't, so SQLite's usual way, a copy renamed into place, fails at the commit. SQLite's own advice is to turn foreign keys off first, which can't be done inside a transaction.

**The oldest code that can use it.** While a release goes out, Workers on the old code and the new both reach one project's database, and the first new one migrates it. Refusing every newer version would fail the old ones until they're gone. The same goes for someone with two versions of the CLI.
