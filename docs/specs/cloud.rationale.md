# Cloud: rationale

## Projects

**Written down in code.** There are only a few, all one person's, so a table to manage them would have one user and no screen. Neon stays where `docs/specs/system.md` → Cloud data puts it, for when there are accounts.

**A secret for private names.** This repository is public, so a private repository listed in its code would be named to everyone, however well the Worker hid it. Its numeric ID, which the D1 binding needs, says only that some private repository uses Selfie.

**A binding, not REST.** The REST API shares one limit across a whole account, needs a token, and adds a hop, and none of that buys anything with a few projects. A binding needs no secret and no migration later: both reach the same SQL through `Sql`.

## Origins

**Another site for Storybooks.** Another subdomain of `selfie.dev` would be the same site, so a branch's Storybook could set cookies the app reads and send requests `SameSite` doesn't stop. A different registrable domain, `selfieusercontent.com`, gets neither, as `dormouseusercontent.com` does for Dormouse. The hackathon used the Worker's workers.dev name, which the Public Suffix List made a site of its own.

**A label that's a hash of the project and the build.** A hostname is seen by DNS and by anyone on the network, where a path isn't. A repository's name there would name a private one, and change on a rename. Its ID, or a hash of that alone, would show which visits are to the same project, and IDs are few enough to hash them all and look one up. A build's own hash can't be guessed, so with it hashed in, the label says neither, and needs no secret and no table: the Worker works it out again from the path. The project is hashed in too, so two with the very same build share nothing. One level of subdomain is what a wildcard certificate covers.

**A sandbox that allows forms.** Without `allow-forms`, a browser never runs a story's own `onSubmit`, so `form-action 'none'` is what stops the form instead. None of this stops a Storybook from drawing a page that looks like someone else's.

**A landing page on another origin.** The landing page loads third-party things, a mailing-list form and video thumbnails, and may load analytics. On its own origin none of it can read the app's pages or ride its cookie. The two are still the same site, so the app's routes keep their own `Origin` checks.

## Pages

**Pull requests from GitHub, when the page is asked for.** CI runs on `push`, before a branch's pull request may exist, and a title changes after, so CI can't be the one to say them. The batches and their statuses are the Worker's own, from D1, and a pull request only names a branch whose batches it already has. A branch with no open pull request is left out, since otherwise every merged branch would stay on the list, and the Worker can't tell merged from abandoned without asking GitHub about each one.

**Of every story first.** A filtered batch, from `selfie render --story` or a page's Render button, says nothing of the stories it left out, so a status, a row, or a page from one reads as if those were fine. `selfie push` sends the newest batch at HEAD, filtered or not, so a filtered one pushed after CI's would turn a failing commit green until the next push. The base already skips one for the same reason (`docs/specs/renders.rationale.md` → Why only a clean batch of every story). A commit or branch with only a filtered batch still shows it, which says how many stories it holds, since showing nothing would hide what was pushed.

**Worked out on each look, for now.** Each row's status comes from the same rule `publish` uses, run again, which is about four D1 calls a row, and the base comparison only for a yellow one. Thirty rows keep that well inside a Worker's budget. Keeping each status as it's posted would make the list one query, and is the next step if the list grows or slows, but it's a change to the store's schema.

## Without Git or a decoder

**A graph, not a list per batch.** Sending what a batch reaches with each batch would store 40 KB per batch, and each commit only adds an edge or two. The graph also lets a later approval be found without asking CI anything, and any cache of references could be built from it.

**Records from whoever pushed.** Decoding in a Worker needs a WebP decoder and a request's CPU for each pair. The machine that pushed has both images and a decoder already, and usually the records `selfie review` kept, so a cloud page reads them in one request, and works out only what nobody pushed.

**Not following a branch's earlier batches.** It needs the earliest author time of a branch's own commits, which needs Git. It's only for a rebase or a force-push, which asks again rather than passing something unseen.

## Commit status

**A status and not a check run.** A status is one call, with a yellow state that means what's meant here. `action_required` on a check run isn't yellow, and a run left `in_progress` goes stale.

**Only a failure is red.** Red is for when the next thing that happens is a code change. A person who doesn't like an image rejects it, saying why, and until it changes, it's simply not approved, which is yellow (`docs/specs/renders.rationale.md` → A rejection isn't a decision).

**Reading again after a post.** A status is posted after its decision is answered, so two for one commit can be under way at once, each read at one moment and posted at another. GitHub keeps whichever reaches it last, and has no way to be told which was read last, so one read before an undo could land after the undo's own and leave a commit green with an image unapproved. Whoever posts last reads again, and posts what it finds, so once the decisions stop, GitHub says what the store says. Requests land on different isolates, so nothing kept in one could put them in order, and a Durable Object per commit is a lot to run for this. Three posts are enough for a commit decided twice more while its status is on its way, and each of those decisions posts for itself.

**What a branch inherited.** A branch's batch is compared with what its history approved, so whatever its base on the default branch still waits for shows on every branch cut from it. Pull requests #70, #71 and #72 each read "21 changed, 11 added, waiting for approval", and each changed none of those 32 images from its base: all were the default branch's own, never approved. Read alone, that can't be told from a branch that changed 32 stories. Telling the two apart needs only the base's images, so it costs one request, and it changes only the words: an inherited change still waits for someone, wherever it's approved. A commit with a batch of the default branch is that branch, which inherits nothing from itself.

**Later commits too.** What a commit is compared with is the newest approval its history reaches, worked out when it's read, so an approval on one pull request already changes how every pull request stacked on it reads, and a merge that has it. Only the status on GitHub stayed behind, yellow until that commit's next push. Saying it again for each later commit that has a batch is what closes that.

**Why 50, and newest first.** What a Worker does after its response gets about 30 seconds, and one invocation has a limit on how many queries and requests it makes, which is lower on the Workers Free plan. Each status here is read twice, so four queries, and a request to GitHub, and GitHub also limits how fast an app may post. Neither limit was measured here. Fifty covers a deep stack with room left, and newest first says it for the work in progress before an old commit that nobody's looking at.

## Releases

**Tagged, as Dormouse's Hosted is.** A release is run by hand, rarely more than once a day, so the day names it, and a second one that day gets a revision. The tag says which commit was live after which run, for a rollback or a bug report, and since it's made only after the live origins answered, a tag is a release that worked. A separate App makes it because `GITHUB_TOKEN` can't be let past a ruleset, and an App can be let past for `app/` tags alone.

## The registry

**In sign-in's Postgres.** It's one small set of rows that every project's requests read at once, beside the accounts that add projects, with one schema, one backup, and one thing to run. A D1 database for it would keep public pages and CI's uploads, which need no session, apart from sign-in being down, but it would be a second shared database to migrate, back up, and restore in step with the first. What each Worker already holds covers most of a short outage instead. One that has just started holds nothing, and fails until Postgres is back.

**The whole list.** It's small, so reading all of it costs about what reading one row does. Looked up by name, every made-up one would reach Postgres, or need remembering, and one that's there would answer at another speed.

**The newest row has a name.** GitHub gives a name to one repository at a time, and says who has it when a project is added, or renamed, so another project listed under it was renamed or deleted since. Refusing the new one would leave its owner stuck until the operator cleaned up, over a project that isn't theirs. The Worker's own code still comes first, since its projects are found without asking Postgres.

**Private names in Neon.** It does mean that Neon holds the names of private repositories, which it didn't.

## Following a rename

**The token is only a hint.** It holds the name its repository had when it was made, signed by GitHub, so it's true of a few minutes ago. A job that was running when its repository was renamed would put the old name back. Asking GitHub costs three requests, once for each rename.

**No webhook.** The App has none, and GitHub's for a transfer goes only to where the App is installed after it. A push comes soon after any rename that matters, and says the same.

**Found by CI, in production.** In 2027-01 a hosted repository's organization was renamed. Every push then failed as if there were no such project, its old page was 404 too, and only the operator could put it right, in SQL.

## Adding a project

**No list from the person's own token.** GitHub would list what someone administers in one request with their token, which would mean keeping it, and it can do whatever they can. Asking about each repository as the App costs more requests, only when someone adds one, and keeps nothing.

**Inviting is beyond the Worker.** It answers the internet, so if it could write an invitation, one bug would open the service to everyone.

## Deleting a project

**Postgres holds the 5 days.** The Worker answers the internet, so a bug in it could ask for any project to be deleted. It would be hidden, and could be brought back for 5 days, since the Worker can neither backdate the asking nor drop the row.

**An hourly run of the app's own Worker.** It already holds the bucket and the objects, which another would have to be given too.

## Rewinding a project

**A token of its own.** The writer's is in the environment of everyday shells and of the agents that work in them, and one wrong request here loses a project's recent decisions until it's undone. It also goes once the CLI signs in, and rewinding stays the operator's.

**A time lands early.** Cloudflare's `getBookmarkForTime` promises only "approximately the given point in time". On 2026-12-29, on a real object given a batch every two minutes, each batch was missing from a rewind to about 65 seconds after it landed, and there by about 90. An earlier one was still missing at 97. No rewind kept anything newer than its time, and all 38 undos brought everything back.

## Nightly copies

**Outside Cloudflare.** Point-in-time recovery covers a mistake in one database, but it goes with the account. The app is what's exposed to the internet, so the key that adds copies is in another Worker, which isn't.

**Text, and not SQLite's own file.** A Durable Object doesn't give its file. Lines of JSON can be read without Selfie's code, or any version of it.

## Limits

**Red while uploads are paused.** Green would say images were checked when they weren't. No status at all looks like Selfie being slow, and a repository that doesn't require one would merge for weeks without noticing. Red is the exception to a status being red only when the code has to change, since here too nothing gets better until someone acts. Turning Selfie off is the owner's to choose, and not something it does by itself.
