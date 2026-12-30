# Access — Rationale

> Informative companion to [access.md](access.md): the evidence behind its rules, keyed by that spec's headings. Nothing here is normative. GitHub facts come from docs.github.com, read 2026-11.

## GitHub App

**Numeric repository ID.** GitHub's OIDC reference describes `repository_id` as a system-generated ID that doesn't change when a repository is renamed. The pages read don't state this for transfers, so test it before relying on it.

## Who can do what

**User tokens.** A GitHub App's user token reaches only what both the user and the app can access, so a private repository needs the app installed. These tokens expire after 8 hours by default, and their refresh tokens after 6 months.

**Anonymous viewers.** GitHub allows unauthenticated requests 60 per hour per IP, which a Worker's shared addresses would exhaust. An installation token starts at 5,000 per hour.

**Why webhooks can't be the only signal.** GitHub says apps do not receive `repository.deleted`, and `repository.transferred` goes only to the new owner's account if the app is installed there. The pages read don't promise delivery. Collaborator and team events also need an organization permission. So access answers expire on their own, and `privatized` and similar events only shorten the wait.

**Signing in through pgstencil.** GitHub sign-in means there's no shared secret to type or leak, and the session, cookie, and CSRF handling are pgstencil's, already audited in Dormouse, rather than this Worker's own. GitHub will authorize anyone who presses the button, and the adapter has no allowlist, so a session says only who someone is, and grants nothing until GitHub has been asked about a project.

**A failed sign-out is an error.** The adapter keeps its rate limit in Postgres and checks it before anything else, so with Postgres unreachable, or past the limit, it answers a sign-out with an error and clears no cookie. Sending the browser on as usual would tell someone on a shared machine they'd signed out with their session still good. An error with a code tells them to try again.

**Asking who it is only where that's used.** Each question is a request to the adapter, which keeps Better Auth's rate limit on, by default 100 requests in 10 seconds from one address. A batch's page asked for a diff and two images for each changed story, 4 at a time, so the 143 stories of PR #108's batch, signed in, asked the adapter over 400 times in a few seconds. Past about 100 it answered 429, those requests failed, and 34 stories were left out of the crosscuts offered (`docs/specs/ui.md` → Screens). Anyone can read an image or a diff anyway, and a decision asks again for itself, so nothing is lost by not asking.

**When the adapter can't say.** A batch's view comes from D1 and R2, and who's asking only decides whether it shows the controls that decide. The adapter needs Postgres for every answer, so failing the view with it would take a public page away from exactly the people with a session cookie, a good one or a stale one, while anyone signed out still saw it. A decision is refused, so nothing is ever recorded without knowing whose it is, and that they may.

**Why a cloud page keeps no record.** A record decides what's offered as a crosscut, and accepting one approves images nobody opened, on the record's keys (`docs/plans/diffs.md` → Decisions). The review routes take a cookie, and anyone can view a public project, so keeping what any viewer's page sent would let anyone plant one. Uploading takes the same access as approving, so a record arrives the way an image does, from `selfie push`, and a cloud page works out what's missing again in each tab. Letting whoever may decide keep theirs would change only that route's access check, and is agreed for later.

**A token per project.** One token for every repository meant a leak from any of them could upload a made-up batch for a real commit in all of them, and set its `selfie` status, and a repository whose policy only lets its automation reach a secret scoped to it couldn't hold one. Each is a Worker secret of its own, named by the repository's ID, rather than one secret holding them all, so rotating one touches no other, `preflight` can see that each project has one from the names Cloudflare lists, since it never shows a value, and there's nothing to parse that could be malformed.

## Who can do what → A person's role

**The installation's token asks.** `GET /repos/{owner}/{repo}/collaborators/{username}/permission` answers an installation token that has only `contents: read` and `pull-requests: read`, tried 2026-12 with a GitHub Actions job's own, which is one. GitHub's docs don't say so. It gave `admin` for an admin, `read` for a stranger to a public repository, and 404 for a login nobody has, each with the account's numeric ID. `permission` is `admin`, `write`, `read`, or `none`, with `maintain` as `write` and `triage` as `read`, by the highest of what the repository, teams, and organization give. A private one, tried the same way, gave `admin` for an admin, and `none` for a stranger.

**`read` says nothing of a public repository.** GitHub gives it to every account there is, so for a project listed here as private whose repository has gone public, it would let in anyone who signed in. Such a project stays hidden until it's listed otherwise, so reading counts only where GitHub says the repository is private. Writing is never given to everyone.

**A login looked up each time.** Better Auth keeps the login someone had when they first signed in. Asking about that one after a rename would ask about whoever took it, and the check of the ID would then lock out the person who was renamed.

## CI uploads

**Verification.** GitHub's discovery document at `https://token.actions.githubusercontent.com/.well-known/openid-configuration`, read 2026-11, names that issuer, a `jwks_uri` of `/.well-known/jwks` under it, and RS256 only. Its claims include `repository_id`, `aud`, and `event_name`. By default `aud` is the repository owner's URL, and a workflow sets its own through `core.getIDToken(audience)`. A workflow needs `id-token: write` to request a token. GitHub's docs state no token lifetime, so verification relies on the token's own `exp`. One asked for in 2026-12 lasted 5 minutes, and was good from 5 minutes before.

**Only some events.** For `pull_request`, the token names the repository the pull request is to, whoever wrote its code, and nothing in it says that's a fork. GitHub gives a fork's run no such token by default, but a private repository can choose to, and `pull_request_target` and `workflow_run` have the repository's own access and are often used to run a fork's code. A push to a branch of the repository itself covers its own pull requests.

**An audience that is the remote.** Whoever is sent a token could send it on. One made for that server alone is no use to them at any other, so a checkout that talks to someone else's Selfie gives away nothing here. The CLI asks for it, rather than the action, since a token handed to it once would run out in the middle of a first push.

**GitHub's own TLS.** GitHub's token service refused a handshake that offers only `X25519MLKEM768`, tried from a job in 2026-12, so the CLI asks it with Node's own settings, and keeps the stricter ones for the remote (`docs/specs/sync.md` → Commands). What crosses there opens nothing once the job ends.

**What a job's token doesn't change.** Any step of the job can ask for one, its build included, where a secret reached only the step that pushed. Both mean that whoever can push a branch can upload, which is what write access allows anyway. A dependency the build runs can too. Building in one job and uploading in another would keep the token from it, but it already has the source, and makes the images that are uploaded. What it would lose is that project's older images, and other commits' statuses, which isn't worth a second job in every repository's workflow.

## Local review server

- **Why `Host`, on top of loopback.** A site can make its own name resolve to `127.0.0.1` after the browser has loaded its page. The browser then treats requests to the server as same-origin with that site, and sends that site's name as `Host`. Loopback alone doesn't stop that, and this check does.
- **Why both a custom header and JSON.** A form can send neither, and a page's `fetch` can only send them after a preflight, which this server never answers with CORS headers. `Origin` then covers a client that does send them from another site. Checked by `cli/test/ui-*.test.ts` with a foreign `Origin` plus the header and the type, and with each form content type.
- **Why `same-origin`, and not `no-referrer`.** Neither tells another site anything. But under `no-referrer` a browser posts a page's own form with `Origin: null`, which is refused, so nobody could delete a project. The review page's `fetch` isn't affected. Seen in Chrome and Edge.
- **Why a Storybook gets its own origin.** A page's scripts can send everything `sameOriginWrites` asks for from that origin, custom header included, so only a different origin keeps a story away from Approve. A port is enough: the browser refuses the review API's responses to any other, and the server refuses its `Origin`. It can't be held to the review page's CSP instead, since Storybook runs inline scripts.
- **Why the Storybook server lists files.** A checkout can hold a symlink whose target is outside its built Storybook. Looking a request up directly on the filesystem follows it, which lets the checkout's Storybook script read that target from its own origin. Listing regular files without following symlinks gives every platform the same boundary and case.
- **Why frames are safe here.** A frame on another origin can't read the page or call the review API as it, and the sandbox stops it navigating the page away. `allow-same-origin` only keeps it on its own origin, where Storybook's preview needs its storage, and it can't lift the sandbox from there, since it isn't the page's origin.
- **Why anything may frame the Storybook of a Dor Tool.** The terminal shows the review page in a frame, through a proxy at an origin it never tells Selfie, and `frame-ancestors` checks every frame above a story. Naming only the review page's own origin leaves every live story blank there (checked in Chromium, 2026-12). The Storybook is read only and can't reach the review API, so a click steered onto it decides nothing. The review page still refuses to be framed, and the terminal's proxy puts its own `frame-ancestors` in place of that.
- **Why refuse framing.** Without it, a site could put the page in an invisible frame and steer a click onto Approve, and every check above would pass.

## Private projects

**A cookie for viewing.** Asking the auth adapter about every image is what passed its rate limit before (Who can do what → Asking who it is only where that's used), and a private project's images can't be served without knowing who's asking. Keeping the answer in a Worker's memory would help only where the next request reaches the same isolate. A signed cookie works in all of them. It's bound to the session's own cookie, so signing out ends it in that browser at once, and a session ended elsewhere can view for up to 5 minutes more.

**Every refusal at the same moment.** Finding out whether a repository is public, and what someone may do in it, takes requests to GitHub, and only where there's a project to ask about, so how long a 404 took would say which. Asking GitHub about a made-up name costs as much and still differs, by which answers are held. Waiting costs only the time of someone who can't see the page anyway, or who has yet to sign in. Someone with a session takes more asking, so they wait longer, which says nothing but that they have one.

**One cookie for each project.** One for all of them would let whoever may see one project see every other.

**The same headers on a refusal.** A page with `Cross-Origin-Opener-Policy` cuts off the window that opened it, and the opener can tell. With it missing from a refusal, any site a viewer visits could open a guessed name in their browser, and learn from which happened whether they can see a project there.

**An origin for each build, not each project.** Pages at one origin hear of each other's storage events, with the other page's whole address, and can read and change each other outright. With one for each project, a branch's Storybook could change what another branch's shows, or send away a build made after its author lost access to the repository.

**`Vary` on a Storybook's files.** They're cached for a year, and WebKit registers a service worker from its cache without asking the server, so a refusal alone never runs there.

**A pass in a Storybook's path.** Built Storybooks are on another site so that their code can't approve anything, and that also keeps the session from them. A query string would be dropped by the relative URLs a Storybook loads its files with, where a path carries through all of them. A link can be passed on, so it runs out, and `Referrer-Policy: no-referrer` keeps it from anywhere a story links to. It changes only once an hour, so that a page asking again doesn't reload its frames.
