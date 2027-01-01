# Cloud

> Status: built, and deployed at `app.selfie.dev`, for a few repositories, public or private.
>
> - See `docs/specs/glossary.md` for vocabulary.
> - Owns the Worker: what it hosts, its pages and origins, how a project's data is reached with no Git and no image decoding, and a commit's status. `docs/specs/access.md` owns who may do what, `docs/specs/sync.md` the routes a push uses, and `docs/specs/ui.md` what the screens show.

## Projects

Source of truth: `ui/src/worker/projects.ts`, `ui/src/worker/index.ts`, `ui/src/worker/app.ts`, `ui/wrangler.toml`; tests in `ui/test/workerd/cloud.workerd.test.ts`, inside workerd, with a stand-in for GitHub.

- **Must list the projects it hosts in the Worker's own code, or, for a repository whose name is private, in the Worker secret `PRIVATE_PROJECTS`**, a JSON list of the same shape, each with its repository's numeric ID, owner, name, default branch, and D1 binding (rationale), and its upload token (`docs/specs/access.md` → Who can do what). A repository in neither, nor in [the registry](#the-registry), is 404, whatever the GitHub App can reach. One in that secret is always private, and GitHub says whether one in the code is (`docs/specs/access.md` → Private projects).
- **Must host the other projects when that secret can't be read, or a project's D1 isn't bound**, but none whose ID an unreadable secret holds, even one listed in the code too, and log so without saying what the secret holds. `ui/wrangler.toml` binds a private project's D1 by its repository's ID alone.
- **Must answer a project's former names, listed with it, each under the owner it has or as `owner/name` under another, and its owner and name in any capitals, as GitHub does**, a page or review route whose path spells them any way but as listed, escapes included, with a 308 to the same path under its owner and name as listed, and `/api/repositories/:owner/:name` with the project, so a checkout whose `origin` still has the old name still pushes, and so does one for a project listed in capitals, since `selfie push` asks in lowercase (`docs/specs/sync.md` → Commands).
- **Must give each project listed here a D1 database of its own, through a Worker binding, named `selfie-project-<id>`**, and its blobs a prefix of its own in one R2 bucket (`docs/specs/store.md` → R2 adapter).
- **Must set up a project's schema on its first request in a Worker's life.**
- **Never share work still under way from one request to another**, only what's finished, such as a kept built Storybook's stories once read, or knowing a schema is set up. A Worker's I/O belongs to the request that started it, so if that request is canceled, as a browser does on navigating away, anything else waiting on it hangs until the runtime gives up with a 503.

## The registry

Source of truth: `ui/src/worker/registry.ts`, `find` in `ui/src/worker/app.ts`, `ui/src/worker/project-object.ts`, `ui/migrations/`; tests in `ui/test/registry.test.ts` and `ui/test/workerd/cloud.workerd.test.ts`.

Projects can also be rows in Postgres, so adding one needs no release. Whoever administers a repository adds it ([Adding a project](#adding-a-project)), or the operator does by hand (`OPERATIONS.md` → Adding a project).

- **Must keep them in the Postgres that signing in uses, in a table of its own**, reached through the same Hyperdrive (rationale). **Must let the Worker's role only read it and add to it, and never change a row but by `rename_project`** ([Following a rename](#following-a-rename))**, or delete one but by `forget_project`** ([Deleting a project](#deleting-a-project)), though it writes sign-in's tables.
- **Must hold for each its repository's numeric ID, owner, name, former names, default branch, whether it's listed as private, which GitHub account added it, by numeric ID, and whether its uploads are paused and any [limits](#limits) of its own**, and no render metadata.
- **Must treat one listed as private as `docs/specs/access.md` → Private projects treats one in `PRIVATE_PROJECTS`**, and take whether any other is public from GitHub. **Must list a private repository as private**, so nothing GitHub says shows it.
- **Must read the whole list at once, at most once a minute, whatever was asked for**, so neither what's sent to Postgres nor how long it takes says whether a name is there (rationale). For 2 minutes after someone adds, renames, or deletes a project, **must read it again for any request from that browser if it's from before then**, by a signed cookie that says only when, since each running Worker holds a list of its own.
- **Must go on using a list for up to an hour while Postgres can't answer**, asking again at most every 5 seconds, and giving up on each answer after 5 (rationale).
- **Must answer every name and ID with the same error when there's no list to use**, a project in `PRIVATE_PROJECTS` included, and none that the Worker's own code lists.
- **Must take what's listed in the Worker's code over a row with the same name.** Otherwise **must take the row that last took a name, by being added or renamed, over any other project that has or had it**, one in `PRIVATE_PROJECTS` included (rationale).
- **Never use a row whose ID the Worker's code or `PRIVATE_PROJECTS` holds**, even if that secret can't be read or that project's D1 isn't bound.
- **Must keep each one's database in a Durable Object named by its repository's numeric ID** (`docs/specs/store.md` → Durable Object adapter), as its R2 prefix is, **and name that object only for a project found here**, since naming one makes it.
- Has no upload token, so its CI uploads with its job's own (`docs/specs/access.md` → CI uploads).

## Adding a project

Source of truth: the `/new` routes in `ui/src/worker/app.ts`, `administered` in `ui/src/worker/github.ts`, `ui/src/worker/sign-ups.ts`, `ui/src/worker/sign-up-page.ts`, `ui/migrations/003_invitations.sql`, `ui/migrations/004_names.sql`; tests in `ui/test/github.test.ts` and `ui/test/workerd/cloud.workerd.test.ts`.

A person adds their own public repository at `/new`: they sign in, install the GitHub App, and pick the repository or give its name. GitHub sends whoever installs the App back there, with an `installation_id`.

- **Must take only a repository the GitHub App is installed on, from someone GitHub says has `admin` in it, by their account's numeric ID**, asked with a token that can read only metadata and is never kept. **Must take an `installation_id` or a name as only where to look**, since anyone can write either.
- **Must list only the repositories that person administers**, from the installation they came from, asking about the 50 most recently pushed of its first 1,000. Any other is added by its name. **Must link to the page of one that's here already**, and offer to add only the rest.
- **Must answer alike, and as late as any refusal to someone signed in (`docs/specs/access.md` → Private projects), whether a repository isn't there, isn't theirs, or doesn't have the App, or GitHub won't say.**
- **Must let in only the GitHub accounts the operator has invited**, by numeric ID, and take a request from anyone else. **Must let the Worker's role record a request, and never an invitation**, and delete either only with the account it's for. `OPERATIONS.md` → Inviting someone says how.
- **Must refuse a private repository, for now.** One that's here already only opens.
- **Must add a repository whatever other project has or had its name**, and it answers to that name from then on ([The registry](#the-registry)). One whose name belongs to another project in the Worker's code is refused like one that isn't there.
- **Must show a project with no batches what to do next**, with one line to give a coding agent, which needs no secret.

## Following a rename

Source of truth: `follow` and the `/new` routes in `ui/src/worker/app.ts`, `namedNow` in `ui/src/worker/github.ts`, `ui/migrations/008_rename_project.sql`; tests in `ui/test/github.test.ts` and `ui/test/workerd/cloud.workerd.test.ts`.

A registered project whose repository, or its owner, is renamed, or that's transferred, is found under its new name from its CI's next push, with everything it had. An admin can also give the new name at `/new`, as in [adding one](#adding-a-project). After a transfer, either needs the GitHub App installed where the repository is now.

- **Must follow only by the repository's numeric ID**: a job's, from its checked token (`docs/specs/access.md` → CI uploads), or that of a repository GitHub says whoever is at `/new` administers.
- **Must take the new name only from GitHub, and a job's token as only a hint that there is one** (rationale).
- **Must follow on any sync route a job asks**, since each running Worker holds a list of its own, and **must read the registry again before asking GitHub**, which is asked at most once every 10 seconds for a repository once it has answered.
- **Must do it within the time a refusal takes** (`docs/specs/access.md` → Private projects), **and answer a job it can't follow as it would have been.**
- **Must keep each former name as `owner/name`**, so an old link, and a checkout whose `origin` still has it, goes on working until another project has that name. Of several projects that had one, the last to be renamed or added answers to it.
- **Must record when it took the name, always as the moment it's renamed**, which is what says who was last to take one ([The registry](#the-registry)).
- **Must change nothing else of a project**, its default branch and whether it's listed as private included.
- **Never rename one listed in the Worker's code or `PRIVATE_PROJECTS`**, which takes a release or a new secret, **nor give one a name that the Worker's code holds for another.**
- **Must offer the new name at `/new` beside a repository that's here under an old one**, and say on the page for a project that isn't found that its admin can update it, whether or not there is one.

## Limits

Source of truth: `ui/src/worker/limits.ts`, `ui/src/worker/limits-page.ts`, `uploadLimitsOf` in `ui/src/worker/app.ts`, `UploadLimits` in `ui/src/server/sync.ts`, `store/src/core/usage.ts`, `ui/migrations/005_limits.sql`; tests in `ui/test/workerd/cloud.workerd.test.ts`.

A registered project may record 2,000,000 renders and store 1,000,000 new files in a month of UTC, and hold 100 GB, in files of at most 10 MB. A file is an image, a pair's record, a built Storybook's file, or its list of them. Those listed in the Worker's code, or in `PRIVATE_PROJECTS`, have no limits.

- **Must count a project's renders, new files, and stored bytes in its own object**, a render and a file that has a row in the same transaction as that row, so sending one again counts nothing twice. A pair's record has no row, so it's counted just before it's kept.
- **Must refuse a file larger than the project's limit before reading it whole**, by its size as sent.
- **Must refuse a new batch once a project has reached a limit or is paused, before anything of it is sent**, and take the rest of one already begun, up to 50,000 renders, 50,000 files, and 5 GB past its limits, so no batch is left half recorded for passing a line in the middle. **Must refuse everything that stores something past that.**
- **Must post a red `selfie` status on the commit of a batch it refuses for this**, saying that uploads are paused and why, and linking to the project's limits (rationale). It's `error`, GitHub's other red state, and not a failed story's `failure`. A commit GitHub doesn't have is refused for that first, and one that already has a finished batch of every story keeps its status, since it was checked.
- **Must refuse with the code `uploads-paused`**, on which `selfie push` says why and fails, and so does the action, so its job is red even if the status can't be posted, or if it's the rest of a batch that's refused.
- **Must replace the red status when that job is rerun once uploads resume**, as any push does.
- **Never post green or yellow for a commit that wasn't checked for this, and never go quiet.** A repository that would rather go on without Selfie stops requiring the status, or takes its workflow out.
- **Must keep showing what a project already has, and keep taking decisions**, whatever its limits.
- **Must let the operator pause a project's uploads, or change its limits, by its row in the registry**, within a minute and without a release (`OPERATIONS.md` → Pausing a project's uploads).
- **Must show a project's limits, and what it's used of them, at `/:owner/:repo/limits`, to whoever may see the project.**

## Deleting a project

Source of truth: `ui/src/worker/deletions.ts`, the `/:owner/:repo/delete` route in `ui/src/worker/app.ts`, `ui/src/worker/delete-page.ts`, `eraseProject` in `store/src/adapters/r2.ts`, `erase` in `ui/src/worker/project-object.ts`, `ui/migrations/006_deletions.sql`; tests in `ui/test/workerd/cloud.workerd.test.ts`.

A repository's admin deletes its registered project at `/:owner/:repo/delete`, by typing its name. One listed in the Worker's code or `PRIVATE_PROJECTS` is the operator's, and has no such page.

- **Must take it only from someone GitHub says has `admin` in that very repository, by their account's numeric ID, asked at that moment**, and never from an answer held from before.
- **Must answer it as a project that doesn't exist from then on**, to its CI and the operator's rewind too, within the minute the registry is held for, and at once in the browser that deleted it. While Postgres can't answer, a Worker goes on using the list it has ([The registry](#the-registry)).
- **Must leave it out of the nightly copies once it's asked for.**
- **Must erase its database, every object under its R2 prefix, and then its rows in Postgres, from 5 days after**, each hour, going on in the next where one runs out of time or fails. Nothing it erases is left 35 days after it was asked for: what outlasts it is the nightly copies, and its object's and Postgres's own point-in-time recovery, none of which goes back more than 30 days ([Recovery](#recovery)).
- **Must have Postgres refuse to drop a project's row sooner**, whatever the Worker asks, by `forget_project`, and **never let the Worker's role say when a deletion was asked for, or take one back** (rationale).
- **Must let the operator bring it back, whole, until then** (`OPERATIONS.md` → Bringing back a deleted project).
- **Never erase one that's also listed in the Worker's code or `PRIVATE_PROJECTS`**, whose R2 prefix is the same.
- **Must refuse to add the repository again until it's erased, and then begin with nothing.**
- **Must answer `GET /api/health/deletions` with 503 if any is a day late, or that can't be known**, and say nothing else. The workflow that asks about [Nightly copies](#nightly-copies) asks this too.

## Rewinding a project

Source of truth: `ui/src/worker/rewind.ts`, `ui/src/worker/project-object.ts`, `ui/scripts/rewind.mjs`; tests in `ui/test/rewind.test.ts` and `ui/test/workerd/cloud.workerd.test.ts`. Neither can rewind a real object, which only Cloudflare does. `OPERATIONS.md` → Rewinding a project says how.

`POST /api/operator/projects/<id>/rewind` takes one registered project's database back to roughly a given time in the last 30 days, by its object's own point-in-time recovery, or to exactly the bookmark that undoes an earlier rewind. A time can land a couple of minutes early (rationale). It touches no other project, and none of its images.

- **Must answer only to `SELFIE_OPERATOR_TOKEN`, a Worker secret, as a bearer token, which opens nothing else** (rationale). To anyone else, the route doesn't exist. **Must answer it for a project that's hosted but not registered as for one that isn't hosted.**
- **Must log the bookmark that undoes it before anything changes, and answer with it even if the rest fails**, since without it there's no going back.
- **Must say how many batches, renders, and decisions it held before and after, and nothing of what's in them.** **Must say what didn't finish in words of its own**, with an error code its log has the error under.
- **Must say it's rewound only once the object has restarted**, which is when it happens, and which fails whatever else was being asked of it, such as an upload.
- **Must bring the database to this release's schema before answering**, since every running Worker already holds that it's there.
- Leaves statuses on GitHub as they were, until each commit's next push or decision.

## Nightly copies

Source of truth: `ui/src/backup/`, `ui/wrangler.backup.toml`, `copy` in `ui/src/worker/project-object.ts`, `ui/scripts/backblaze.mjs`, `ui/scripts/restore-copy.ts`, `.github/workflows/nightly-copies.yml`; tests in `ui/test/copies.test.ts` and `ui/test/workerd/cloud.workerd.test.ts`. `OPERATIONS.md` → Nightly copies says how to set them up and load one.

The Worker `selfie-backup` copies the registry, and every registered project's database, to a Backblaze B2 bucket each night. It holds no image and no built Storybook, and a project with a D1 database of its own isn't copied.

- **Must copy every project every night, changed or not**, since each copy is deleted after 30 days, and a quiet project would be left with none.
- **Must lock each copy for 30 days when it's kept, in B2's compliance mode, which not even the bucket's owner can undo, and have B2 delete it by itself after.** The bucket's own settings do both, and **must fail a copy that B2 doesn't say is locked**.
- **Must give the key that adds copies to `selfie-backup` alone**, which serves nothing, and **never give it one that can read or delete a copy.**
- **Must copy a database as it is at one moment.** It's read a part at a time, so one that's written to meanwhile is copied again from the start, up to 5 times in the night.
- **Must hold in a copy all it takes to load it: each table's and index's SQL, every row, and how many there are**, so that one that was cut short is refused.
- **Must name a copy by its project's numeric ID and the UTC day**, and log a failure by that ID alone.
- **Must go on to the other projects when one fails, and record in Postgres how many did.**
- **Must answer `GET /api/health/copies` with 503 unless the latest night's copies were done in the last 26 hours and none failed**, and say nothing else, since anyone can ask. A workflow asks each morning, and fails if it isn't 200, so a night that never ran is noticed too.

## Origins

- **Must match each complete origin, its scheme included: serve the review page, its routes, the sync routes, and sign-in from `APP_ORIGIN`, `https://app.selfie.dev`, and kept built Storybooks only from subdomains of `STORYBOOK_SITE`, `https://selfieusercontent.com`, a different site**, since a built Storybook is the code of whatever branch was built, and on the app's site it could approve its own images (rationale).
- **Must answer each of `FORMER_ORIGINS`, `https://hackathon.selfie.dev`, with a 308 to the same path and query on `APP_ORIGIN`**, so a link to one still lands. A `selfie push` or `selfie pull` pointed at one doesn't follow it, and says where it points (`docs/specs/sync.md` → Commands).
- **Must answer any other host with 421**, so no other name for the Worker is an alias for the app. The Worker has no workers.dev name.
- **Must serve `/assets/*` with `pageHeaders` too**, since a Web Worker is held to the policy its own script comes with, and not to the page's.
- **Never serve the landing page from `APP_ORIGIN`.** `selfie.dev` is `site/`, on Cloudflare Pages, so nothing it loads shares an origin with the session cookie (rationale).
- **Must serve each built Storybook only from an origin of its own, `https://<label>.selfieusercontent.com`**, where the label is the first 32 hex digits of the SHA-256 of `<project>/<hash>`, the project being its repository's numeric ID, and answer 404 for it at any other (rationale). Source of truth: `ui/src/worker/storybook-origins.ts`; tests in `ui/test/worker-projects.test.ts`.
- **Must answer nothing on a Storybook's origin but `/<project>/built-storybooks/<hash>/…`, and a private project's `/<project>/<pass>/built-storybooks/<hash>/…`** (`docs/specs/access.md` → Private projects), with `storybookHeaders` letting only itself and the review origin frame it. **Must answer 404 to everything on `STORYBOOK_SITE`'s own origin.**
- **Must sandbox every built Storybook with its CSP, however it's opened**, so it can't open a window or start a download, **and let its forms submit to nowhere** (rationale).

## Pages

| Route | What it is |
|---|---|
| `/` | Redirects to the first project anyone may see, whoever asks, or to `/sign-in` if there's none. **Never to a private one**, since how long finding out took would say how many there are |
| `/new` | Where someone adds their repository, or asks to be invited ([Adding a project](#adding-a-project)), or a redirect to sign in |
| `/sign-in` | A button that starts signing in through GitHub (`docs/specs/access.md` → Who can do what) |
| `/api/auth/callback/github` | GitHub's return from signing in, to pgstencil's adapter |
| `/signed-in` | Where the adapter sends a browser after GitHub: on to where it was going |
| `/sign-out` | Ends the session |
| `/account` | Where someone signs out, or deletes their account (`docs/specs/access.md` → Deleting an account), or a redirect to sign in |
| `/api/…` | The sync routes (`docs/specs/sync.md` → Routes), and the operator's rewind ([Rewinding a project](#rewinding-a-project)) |
| `/:owner/:repo/api/…` | The review routes (`docs/specs/ui.md` → Routes), with `pageHeaders` and `sameOriginWrites` |
| `/:owner/:repo/limits` | What a registered project has used of its [limits](#limits) |
| `/:owner/:repo/delete` | Where a registered project's admin deletes it ([Deleting a project](#deleting-a-project)), or a redirect to sign in |
| `/:owner/:repo`, `/:owner/:repo/…` | The client's one document, with `<meta name="selfie-base">` saying which project it's in |

- **Must keep every client path and request under that base**, through `BASE` in `ui/src/client/base.ts`, which is empty for a local server, whose paths don't change.
- **Must take a branch's or a commit's newest finished batch, wherever this spec names one, to be its newest of every story, and a filtered one only if it has none** (rationale). Source of truth: `RenderBatches.newestFinishedWhole` in `store/src/core/render-batches.ts`, `publish` in `ui/src/worker/app.ts`.
- **Must show a project's page from the newest finished batch on its default branch, or else the newest anywhere**, since there's no checkout to have a HEAD.
- **Must say what's up for review on a project's page, in place of where a checkout stands** (`docs/specs/ui.md` → Screens): the default branch, then each open pull request, most recently updated first, up to 30, each with its number, title, and branch, and its branch's newest finished batch, linked, with its commit and what that commit's status says, from the same rule as [Commit status](#commit-status) (rationale). It says when a pull request's newest commit isn't that batch's, when there's no batch, and when it's from a fork, whose branch name says nothing about this repository's. Source of truth: `statusOfBatch` and `reviews` in `ui/src/server/hosted.ts`, `openPullRequests` in `ui/src/worker/github.ts`, `ui/src/client/Reviews.tsx`.
- **Must give a batch's context the open pull request from its branch**, from the same list, and never a fork's, so its pages can send someone on to it once every image has a decision (`docs/specs/ui.md` → Screens).
- **Must keep a project's open pull requests for a minute, and GitHub's refusal to list them for 15 seconds, and give up on GitHub after 5 seconds**, listing only the default branch then, so looking at the page doesn't ask GitHub each time, and GitHub being down or slow doesn't take the page with it.
- **Never offer rendering or notes here.** `hostedReviewSource` answers `read-only`, and the client leaves them out, since they belong to a person's own machine (**Scope: remote-notes** in `docs/specs/feedback.md`).
- **Must show someone who may see a project but not decide in it everything but the controls that decide**, in their place a link to sign in, or, once they have, what approving takes.

## Without Git or a decoder

Source of truth: `ui/src/server/hosted.ts`, `RenderBatches.compareReached` and `recordCommits` in `store/src/core/render-batches.ts`, `DerivedBlobs` in `store/src/core/derived-blobs.ts`; `uploadCommits` and `uploadRecords` in `cli/src/sync.ts`; tests in `ui/test/workerd/cloud.workerd.test.ts`.

- **Must learn what a commit reaches from `commit_parents`, which a push fills from `git rev-list --parents`**, walked in SQL, through every recorded parent, so what history reaches means here what it means locally (`docs/specs/renders.md` → Approvals), but for the commits of a branch's earlier batches, which aren't followed yet (rationale).
- **Must be told a pair's record by whoever pushed, who has to fetch what it's compared with to work it out**, since a Worker can't decode an image (rationale), **and keep it in R2 unread** (`docs/specs/sync.md` → What a store takes), **and never work one out.** A pair with no record, as when a later approval changed what a batch is compared with, is worked out by each page that shows it (`docs/specs/ui.md` → Screens), which keeps nothing here (`docs/specs/access.md` → Who can do what).
- **Must answer `POST /api/derived/read` for anyone who can see the project**, so up to 200 records (`docs/specs/ui.md` → Routes) are one request and one answer, read from R2 six at a time (`docs/specs/store.md` → Derived blobs).
- **Must take a built Storybook's files, and only what's missing**, then write its row last, as `docs/specs/store.md` → Built Storybooks says.

## Commit status

Source of truth: `commitStatusOf` in `ui/src/shared/commit-status.ts`, `publish` and `publishDecided` in `ui/src/worker/app.ts`, `RenderBatches.compareWithBaseReached` and `RenderBatches.batchesAffected` in `store/src/core/render-batches.ts`, `.github/actions/selfie/action.yml`.

| State | When | Says, for example |
|---|---|---|
| `failure`, red | A story failed, so someone has to change the code | "1 story failed" |
| `pending`, yellow | Only a filtered batch, or zero stories rendered, with no failures | "Filtered render, waiting for a full batch" |
| `pending`, yellow | Something is changed, added, or removed and not approved, so a writer has to look. That includes one whose approval was undone | "21 changed, 11 added, waiting for approval"; on a branch, "Changes nothing from main; 32 inherited changes wait for approval" or "3 changed by this branch, and 29 inherited from main, waiting for approval" |
| `success`, green | An unfiltered batch rendered at least one story and every story matches what its history approved | "145 stories match what's approved" |

- **Must post one status per commit, in the context `selfie`, linking to its batch's page.**
- **Must post it from the newest finished batch at that commit in any environment of the kind, as [Pages](#pages) takes it, at the end of a push and on every decision made here, after answering**, so nobody waits on GitHub to see their decision.
- **Must read a commit again after posting its status, and post again if it reads differently, up to three posts in all**, so the status GitHub ends on is what the commit reads as, whichever post reached it last (rationale).
- **Must tell apart, in a yellow status waiting for approval, what a commit's branch changed from what it inherited**, unless the commit has a batch of the default branch or its batch has no base (`docs/specs/renders.md` → Approved since a base), when it counts each state alone (rationale). A story waiting for approval is inherited when the base has the very same image, or, for a removal, lacks it too, and the branch's own otherwise. The state and what blocks never depend on it.
- **Must keep a description within GitHub's 140 characters**, naming the default branch as "the default branch" if its own name would go past them.
- **Must, on a decision made here, after its own commit's, post it again for each later commit whose history reaches that commit, by `commit_parents`, and has a finished batch in an environment of the same kind (`docs/specs/renders.md` → Environment kinds)**, so a stack of pull requests turns green when one low in it is approved (rationale). It follows all recorded descendants and posts at most 50 of these, newest batch first. **May post a state a commit already has.** A later commit beyond those keeps its status until its next push, or a decision on it.
- **Must refresh statuses after a sync changes decisions**, using the same walk from all the changed commits together, including those commits themselves. Refresh at most 50 commits per `POST /decisions` request, once per commit, newest batch first. A replay or a losing decision alone triggers no refresh. An explicit end-of-push status is independent of this refresh.
- **Must keep a decision if GitHub can't take its status**, and log why, and go on to the next commit. The next decision or push says it again.
- **Must leave a repository's own tools alone in that action**, installing Selfie's dependencies with its own pnpm, since a repository may pin another for its build.
- **Must render on every pushed branch, through `.github/actions/selfie` on an arm64 runner, with all of a commit's history**, so what's pinned matches (`docs/specs/render.md`) and what it reaches is known. A failed story is a result the status says, and only a push that fails fails the action.
- **Must give how many stories failed as the action's `failed-count` output.**
- **Never make a commit's status required from here.** Whether `selfie` blocks a merge is the repository owner's choice, in branch protection.

## Hosting usage

- **Must attribute the app Worker's fetch requests and runtime CPU milliseconds to the UTC date the request began, the project listed in the Worker's code or `PRIVATE_PROJECTS`, and sync, review, or hosted Storybook traffic.** Sign-in, shared assets, redirects from former origins, and requests outside a listed project's routes count as shared.
- **Never expose the usage dataset or benchmark reports through a public route.**
- **Must send only the project ID or `shared`, activity, UTC day, request count, and CPU total to the usage dataset.** Source of truth: `ui/src/worker/usage.ts`.
- **Must preserve the provider's usage units and identify the coverage of a project's cost estimate**, including shared Worker totals and when physical storage was observed. Collection and invoice reconciliation: `OPERATIONS.md` → Hosting costs.

## Releases

Source of truth: `.github/workflows/app-production.yml`, `ui/scripts/production.mjs`, `ui/scripts/production-tag.ts`; tests in `ui/test/production-tag.test.ts`.

- **Must deploy only from `app-production.yml`, run by hand on `main`**, after its preflight (`OPERATIONS.md` → Releasing).
- **Must tag what it deployed only after the live origins pass `smoke`, with an annotated tag `app/YYYY-MM-DD`, the day in Los Angeles, then `app/YYYY-MM-DD--r2`, `--r3`, and so on, for that day's later releases**, its message naming the run and attempt, so what was live when is in the repository (rationale).
- **Must give a rerun of only the tag job the tag its first attempt made, and never move or delete a release tag.** A name taken meanwhile fails the job.
- **Must create an `app/` tag only with the `selfie-tagger` App's token, minted for this repository's contents alone, in the `app-release-tag` environment, which no other job enters** (`OPERATIONS.md` → Setting up release tags).

## Future

### The rest of the registry

**Scope: project-registry** — [The registry](#the-registry) is built.

- **Must count a registered project's usage as its own**, which is shared for now, since the Tail Worker doesn't read the registry ([Hosting usage](#hosting-usage)).
- `PRIVATE_PROJECTS` and the list in the Worker's code go once their projects are here.

### Moving to project objects

- **Must move one project at a time**, with its uploads and decisions refused meanwhile, then compare every table's row count, and every decision, before its row in the registry names the object.
- **Must keep its D1 database unchanged for 30 days after**, and then delete it. Its R2 objects don't move.

### More limits

- **Must count what a project's database holds, its commits and batches among it**, which only the files and renders beside them bound now.
- **Must limit what one account's projects use together**, once anyone can add them without an invitation.

### Projects whose App is gone

**Scope: project-deletion** — [Deleting a project](#deleting-a-project) is built.

- **Must do the same, after a longer wait, for a project whose GitHub App was uninstalled**, whose admin can't delete it here, since only the App can ask GitHub who they are.

### Recovery

**Scope: recovery**

- **Must keep the restore window of the registry's Postgres at 30 days or less**, a setting of its Neon project that `OPERATIONS.md` says and the release's preflight checks.
- **Must restore a copy on a schedule into an object nobody can reach, and compare its row counts and decisions**, saying so if one fails.
- **Never delete an R2 object of a project that's still here in under 35 days from when nothing refers to it**, so a database taken back never refers to what's gone. Deleting a whole project doesn't wait for this, since there's no going back to it after its 5 days.

### Adding a project

**Scope: onboarding** — [Adding a public repository](#adding-a-project) is built.

- **Must take a private one too**, listed as private.
- **Must show someone signed in the projects they've added.**
- **Must link to the project's [limits](#limits) from its page**, which links to [deleting it](#deleting-a-project).

### Smaller things

- A status saying a commit is still rendering, between a push and its batch. Until then a commit has no `selfie` status for those minutes.
- Following a branch's earlier batches, so a force-push keeps the approvals its old commits had. Until then it asks again.
- A status on a fork's pull request, which gets no upload token (`docs/specs/access.md` → Pull requests from forks).
- A list of a project's commits and batches.
- A project's own `hunkMergeDistance`, since nothing here reads its config. Hunks group at the default of 12.
- Rate limits on anonymous requests (`docs/specs/access.md` → Serving images).
- More people, which is **Scope: github-access** (`docs/specs/access.md` → Future).
