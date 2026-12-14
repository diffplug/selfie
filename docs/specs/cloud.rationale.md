# Cloud: rationale

## Projects

**Written down in code.** There are only ever going to be a few, all public, and all one person's, so a table to manage them would have one user and no screen. Neon stays where `docs/specs/system.md` → Cloud data puts it, for when there are accounts.

**A binding, not REST.** The REST API shares one limit across a whole account, needs a token, and adds a hop, and none of that buys anything with a few projects. A binding needs no secret and no migration later: both reach the same SQL through `Sql`.

## Origins

**Another site for Storybooks.** Another subdomain of `selfie.dev` would be the same site, so a branch's Storybook could set cookies the app reads and send requests `SameSite` doesn't stop. A different registrable domain, `selfieusercontent.com`, gets neither, as `dormouseusercontent.com` does for Dormouse. The hackathon used the Worker's workers.dev name, which the Public Suffix List made a site of its own.

**A landing page on another origin.** The landing page loads third-party things, a mailing-list form and video thumbnails, and may load analytics. On its own origin none of it can read the app's pages or ride its cookie. The two are still the same site, so the app's routes keep their own `Origin` checks.

## Pages

**Pull requests from GitHub, when the page is asked for.** CI runs on `push`, before a branch's pull request may exist, and a title changes after, so CI can't be the one to say them. The batches and their statuses are the Worker's own, from D1, and a pull request only names a branch whose batches it already has. A branch with no open pull request is left out, since otherwise every merged branch would stay on the list, and the Worker can't tell merged from abandoned without asking GitHub about each one.

**Of every story first.** A filtered batch, from `selfie render --story` or a page's Render button, says nothing of the stories it left out, so a status, a row, or a page from one reads as if those were fine. `selfie push` sends the newest batch at HEAD, filtered or not, so a filtered one pushed after CI's would turn a failing commit green until the next push. The base already skips one for the same reason (`docs/specs/renders.rationale.md` → Why only a clean batch of every story). A commit or branch with only a filtered batch still shows it, which says how many stories it holds, since showing nothing would hide what was pushed.

**Worked out on each look, for now.** Each row's status comes from the same rule `publish` uses, run again, which is about four D1 calls a row, and one or two of the base only for one with something waiting for approval. Thirty rows keep that well inside a Worker's budget. Keeping each status as it's posted would make the list one query, and is the next step if the list grows or slows, but it's a change to the store's schema.

## Without Git or a decoder

**A graph, not a list per batch.** Sending what a batch reaches with each batch would store 40 KB per batch, and each commit only adds an edge or two. The graph also lets a later approval be found without asking CI anything, and any cache of references could be built from it.

**Records from whoever pushed.** Decoding in a Worker needs a WebP decoder and a request's CPU for each pair. The machine that pushed has both images and a decoder already, and usually the records `selfie review` kept, so a cloud page reads them in one request, and works out only what nobody pushed.

**Not following a branch's earlier batches.** It needs the earliest author time of a branch's own commits, which needs Git. It's only for a rebase or a force-push, which asks again rather than passing something unseen.

## Commit status

**A status and not a check run.** A status is one call, with a yellow state that means what's meant here. `action_required` on a check run isn't yellow, and a run left `in_progress` goes stale.

**Only a failure is red.** Red is for when the next thing that happens is a code change. A person who doesn't like an image rejects it, saying why, and until it changes, it's simply not approved, which is yellow (`docs/specs/renders.rationale.md` → A rejection isn't a decision).

**Reading again after a post.** A status is posted after its decision is answered, so two for one commit can be under way at once, each read at one moment and posted at another. GitHub keeps whichever reaches it last, and has no way to be told which was read last, so one read before an undo could land after the undo's own and leave a commit green with an image unapproved. Whoever posts last reads again, and posts what it finds, so once the decisions stop, GitHub says what the store says. Requests land on different isolates, so nothing kept in one could put them in order, and a Durable Object per commit is a lot to run for this. Three posts are enough for a commit decided twice more while its status is on its way, and each of those decisions posts for itself.

**What a branch inherited.** Whatever a branch's base still waits for shows on every branch cut from it (`docs/specs/renders.rationale.md` → Changed since a base). Waiting for that too would hold a branch up for work that isn't its own: on 2026-12-14, diffplug/dormouse#2383 changed one test file and was yellow for 13 images a merge had left unapproved on `main`, which were approved minutes later on another pull request it couldn't reach. A pull request's status answers whether it changed anything nobody approved, and the default branch's own stays yellow for what it's owed. A commit with a batch of the default branch is that branch, which inherits nothing from itself.

**Why the base has to wait for it too.** A branch can approve a new image and then go back to its base's. It has the base's image, but its newest approval is of the other, so once it merges, the default branch reads the story as changed. Green would let that through, and say the default branch waits for something it doesn't. Asking costs one more comparison, only for a commit with something waiting that its base has too.

**Later commits too.** What a commit is compared with is the newest approval its history reaches, worked out when it's read, so an approval on one pull request already changes how every pull request stacked on it reads, and a merge that has it. Only the status on GitHub stayed behind, yellow until that commit's next push. Saying it again for each later commit that has a batch is what closes that.

**Why 50, and newest first.** What a Worker does after its response gets about 30 seconds, and one invocation has a limit on how many queries and requests it makes, which is lower on the Workers Free plan. Each status here is read twice, so four queries, and a request to GitHub, and GitHub also limits how fast an app may post. Neither limit was measured here. Fifty covers a deep stack with room left, and newest first says it for the work in progress before an old commit that nobody's looking at.

## Releases

**Tagged, as Dormouse's Hosted is.** A release is run by hand, rarely more than once a day, so the day names it, and a second one that day gets a revision. The tag says which commit was live after which run, for a rollback or a bug report, and since it's made only after the live origins answered, a tag is a release that worked. A separate App makes it because `GITHUB_TOKEN` can't be let past a ruleset, and an App can be let past for `app/` tags alone.
