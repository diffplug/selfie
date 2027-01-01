# Access

> Status: partly built — the [local review server](#local-review-server) and [who can do what](#who-can-do-what) in the cloud, for projects [public or private](#private-projects), are built; everything under `## Future` is design.
>
> - See `docs/specs/glossary.md` for project, image, and store.
> - Owns the GitHub App, who can see and change a project, and how images are served. Where account data lives belongs to `docs/specs/system.md` → Cloud data; how bytes are stored belongs to `docs/specs/store.md`.

## Local review server

Source of truth: `loopbackHosts` in `ui/src/server/local.ts`, and `sameOriginWrites` and `pageHeaders` in `ui/src/server/app.ts`, which any deployment keeps; tests in `cli/test/ui-*.test.ts`. `docs/specs/ui.md` owns the routes.

There's no login on this server, since anyone who can reach loopback on the machine already has the store's files.

- **Must listen only on loopback and check the `Host` header**, so a website the user visits can't read their renders through it, by pointing its own DNS name at `127.0.0.1` for one (rationale). The header must be `127.0.0.1:<port>` or `localhost:<port>`, with the port it is listening on, and anything else gets 403.
- **Must refuse a request whose `Origin` isn't this server's**, whatever its method.
- **Must require `Content-Type: application/json` and the header `X-Selfie-Request: review-ui` on anything but GET and HEAD**, so a form or a page on another site can't approve anything, and must send no CORS headers, so a page's own attempt fails its preflight (rationale).
- **Must send `Referrer-Policy: same-origin`**, so no other site is told an address here, and a browser still names this server as the `Origin` of its own forms (rationale).
- **Must refuse to be framed and to be embedded**, with `frame-ancestors 'none'`, `X-Frame-Options: DENY`, and `Cross-Origin-Resource-Policy: same-origin`, so another site can't steer a click on Approve (rationale), on every response, refusals included. `Content-Security-Policy` is exactly `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`, with `frame-src` naming the hosted Storybook's origin if there is one, and with `--dev`, `script-src 'self'` and a nonce made for that run, through `hono/secure-headers`. Its `default-src 'self'` is what lets the page start the differ's Web Worker from `/assets/` (`docs/specs/ui.md` → Package), and draw the diff image it answers with as a `blob:`.
- **Must host a Storybook on a loopback port of its own, read only, never on the review server's origin**, since its code is whatever branch was built, and on that origin it could approve its own images (rationale). The `Host` check applies to it too. It may be framed only by itself, since Storybook frames its own preview, and by the review page, or by anything when Selfie runs as a Dor Tool (`docs/specs/cli.md` → As a Dor Tool, rationale), and it serves nothing from a directory with no `iframe.html`. Kept built Storybooks share that origin (`docs/specs/ui.md` → Routes).
- **Must serve only regular files that the built Storybook owns, by their exact case, and never follow a symlink to a file or directory** (rationale).
- **Must add Selfie's live story script to every `iframe.html` it serves, hosted or kept, as the first thing it runs, and add nothing to any other file, sending that page with `Cache-Control: no-store`**, since the script is this Selfie's and the page is the build's (`docs/specs/feedback.md` → Live notes). The script answers only the page framing it, and that page takes an answer only from its own frame, at the hosted Storybook's origin.
- **Must let the review page frame only the hosted Storybook's origin, and sandbox every frame, without `allow-top-navigation`**, so a story can't steer the review page, and can't read it, being another origin (rationale).
- **Must serve an image only through the app, by a validated hash, with `Cache-Control: private`**, never by naming where it is on disk. Reserved: [Serving images](#serving-images) holds the same for the cloud.
- **May answer an error with the failure's own message**, a path on this machine included, as the terminal running `selfie ui` would show it.

## Who can do what

Source of truth: `accessOf` in `ui/src/worker/github.ts`, `ui/src/worker/login.ts`, `ui/src/worker/auth.ts`, `ui/src/worker/sign-in-page.ts`, `viewerOf`, `accessOfPerson`, and `accessOf` in `ui/src/worker/app.ts`, `batchView` in `ui/src/server/hosted.ts`, `preflight` in `ui/scripts/production.mjs`; tests in `ui/test/github.test.ts` and `ui/test/workerd/cloud.workerd.test.ts`. `docs/specs/cloud.md` says what the Worker hosts.

GitHub decides what a person may do, and Selfie keeps no member list of its own.

| Who | How they're known | View a public project | View a private project | Upload | Approve, or undo it |
|---|---|---|---|---|---|
| Anyone | Nothing | Yes | No | No | No |
| CI | A token GitHub signed for its Actions job ([CI uploads](#ci-uploads)); or its project's own upload token, the repository secret `SELFIE_UPLOAD_TOKEN` and the Worker secret `SELFIE_UPLOAD_TOKEN_<repository id>`, as a bearer token | Yes | Its own, to fetch what a new image is compared with | Its own project's | No |
| Someone signed in | Their GitHub account's numeric ID, signed in through `/sign-in` for a session cookie | Yes | If GitHub says they can read it | No | If GitHub says they can write to it |
| The operator, in projects listed with the Worker and never in [the registry](cloud.md#the-registry) | `SELFIE_WRITER_TOKEN`, a Worker secret, as a bearer token, until [the CLI signs in](#signing-in) | Yes | Yes | Yes | Yes, as `nedtwigg` |

- **Must keep the writer token, the operator token, and the upload tokens only in Worker secrets, and compare them by digest**, so how long a comparison takes says nothing of a guess. **Must match nothing with a secret that's missing or empty.**
- The operator's token, `SELFIE_OPERATOR_TOKEN`, only rewinds a project, and shows nothing of one (`docs/specs/cloud.md` → Rewinding a project).
- **Must give each project an upload token of its own, and take it in that project alone** (rationale). Another project's token is refused as any wrong token is, and a project whose token is missing or empty takes no upload token at all.
- **Must sign in only through GitHub, with pgstencil's Better Auth adapter (`@pgstencil/auth`), using the GitHub App's own OAuth client**, its users and sessions in Postgres through an uncached Hyperdrive, and its cookies named `__Host-` (rationale).
- **Must ask GitHub what a person may do in a project's own repository with that repository's installation token, so no person's GitHub token is ever kept, and by their account's numeric ID** (rationale). It's asked for by login, which can be renamed and taken by someone else, so **must look the login up from the ID each time, and count an answer about any other ID as no access**. It's asked of the repository by name too, so **must count any role as no access unless GitHub also answers under that name with the repository's own numeric ID**.
- **Must let someone approve, or undo an approval, only if GitHub says they have `write` or `admin`, and record it as by their login.**
- **Must count `read` as letting someone view a project only if GitHub says that very repository is private**, since it says `read` of everyone there is when it's public (rationale).
- **Must hold what GitHub says of one person in one project for at most 5 minutes**, as [Private projects](#private-projects) holds whether a repository is public, for decisions too. **Must let nobody in, and take no decision, when it isn't known.**
- **Must let anyone with a GitHub account sign in, and never take a session as saying what they may do.** **Must say who they are and what approving takes, in place of the controls that decide, to someone signed in who may not**, and refuse their decision with `may-not-approve`.
- **Must answer a sign-out the adapter failed as an error, never as if the session had ended** (rationale).
- **Must drive the adapter from the Worker, and let nothing outside reach it but GitHub's callback, `GET /api/auth/callback/github`.** Its CSRF token, its sign-in and sign-out writes, and its account list are only ever the Worker's own requests to it, and its email routes are reached by nothing. It's given only its own bindings, and an email sender that sends nothing.
- **Must ask the adapter who a review request is from only where the answer is used: a batch's view, which says whether they may decide, and a decision.** An image, a diff, and every other read of a public project never reach it (rationale), and a private one's ask it only as [Private projects](#private-projects) says. **Must show a batch's view as to someone signed out when the adapter can't say who's asking, and refuse their decision** (rationale).
- **Must refuse a sign-in or sign-out from another site, and send a person only to a path on this site after signing in, as a browser resolves it**, held in a 10-minute `__Host-` cookie, since the adapter returns everyone to one fixed path.
- **Must read a sign-in's form no further than 16 KiB, refusing more with 413**, as the sync routes read a body (`docs/specs/sync.md` → Routes).
- **Must end a sign-in GitHub or the adapter failed at `/sign-in?failed=<error code>`**, logging what the adapter answered under that code, and show the code only if it's one the Worker could have made (`docs/specs/ui.md` → ReviewSource).
- **Must keep `sameOriginWrites` and `pageHeaders` on the review routes.** The sync routes answer only to a bearer token, and never read a cookie.
- **Never keep what a cloud page worked out of a pair**, whoever's signed in: `PUT /api/derived/...` answers `read-only` (`docs/specs/ui.md` → Routes), and a record reaches R2 only as an upload, through the sync routes (rationale). On someone's own machine the page keeps it, as any other change it makes.
- **Must use one GitHub App with only `statuses: write`, `contents: read`, and `pull requests: read` on repositories, `email addresses: read` on accounts, and no webhook**, to say whether a repository has a commit, to post a commit's status, to list a project's open pull requests (`docs/specs/cloud.md` → Pages), to ask what a person may do, and, through its OAuth client, to sign people in. The adapter reads a signed-in account's verified primary email, and fails a sign-in it can't read it for, so the account permission is what signing in needs. **Its private key and client secret stay in Worker secrets.**
- **Must refuse a commit GitHub doesn't have**, as `docs/specs/sync.md` → What a store takes says, and treat any other answer from GitHub as an error.
- **Must forget a repository's installation token when GitHub refuses it with 401, and ask once more with a new one**, so a reinstalled App or a revoked token works on the next request, not once the kept token would have run out.
- **Must ask for each installation token for one repository alone, by its numeric ID**, so nothing is read from or posted to another repository that has since taken its name. **May** ask for one that reads only metadata for a repository's name, or an installation, to find what someone may add (`docs/specs/cloud.md` → Adding a project), or for one repository, to find what it's called now (Following a rename, there).
- **Never name a repository in an error but by its ID**, since errors are logged, and a private one's name is private.
- **Never give an R2 bucket the Worker binds a public URL**, neither its `r2.dev` access nor a custom domain, so every image goes through the Worker. A release fails if one has either.

## Deleting an account

Source of truth: `ui/migrations/007_forget_account.sql`, the `/account` routes in `ui/src/worker/app.ts`, `ui/src/worker/account-page.ts`; tests in `ui/test/workerd/cloud.workerd.test.ts`.

Someone signs out, or deletes their account, at `/account`, which their name on a batch's page links to, and so does `/new`.

- **Must delete at once, by the numeric ID the adapter gives their session, their account:** sign-in's user, with its name, email, and picture, its GitHub account, its every session, and its invitation, or that they asked for one.
- **Must say it's deleted only once it is**, and then have the browser drop its session's cookies, whether or not the adapter still knows it.
- **Must leave the projects they added and any deletion of one they asked for, whose rows hold their account's numeric ID, and their approvals, which hold their login**, since all are the project's record, and say so before they delete it and after. They go with the project (`docs/specs/cloud.md` → Deleting a project).
- Postgres's own point-in-time recovery holds what was deleted for at most 30 days more (`docs/specs/cloud.md` → Recovery). No nightly copy ever holds it.
- Signing in again makes a new account, which isn't invited.

## CI uploads

Source of truth: `ui/src/worker/actions-tokens.ts`, `jobOf` and `accessOf` in `ui/src/worker/app.ts`, `UPLOAD_EVENTS` in `ui/src/shared/sync-api.ts`, `jobToken` in `cli/src/sync.ts`; tests in `ui/test/actions-tokens.test.ts`, `ui/test/workerd/cloud.workerd.test.ts`, and `cli/test/sync.test.ts`.

A repository's GitHub Actions can upload with the OpenID Connect token GitHub gives a job, so the repository holds no secret of Selfie's. Its upload token, if it has one, works too, until [the last is gone](#future).

- **Must check every such token before taking anything from it:** an RS256 signature by a key GitHub publishes, the issuer `https://token.actions.githubusercontent.com`, a time it's good for, an audience that is this service's own origin and nothing else, and a `repository_id` (rationale). Its `repository` is taken only as where a project may have been renamed to (`docs/specs/cloud.md` → Following a rename). A token for any other audience was meant for another service.
- **Must take one only for the project whose repository has that numeric ID**, to upload to it, and to view it only as an upload needs, to fetch what a new image is compared with. **Never to approve or undo an approval**, since it says which workflow is asking, and not which person.
- **Must take one only from a job that `push`, `workflow_dispatch`, `schedule`, `merge_group`, or `repository_dispatch` started**, which run only code that someone with write access pushed, merged, or queued to merge. A pull request's own events don't say whether its code is a fork's (rationale).
- **Must check it before looking for a project, and fail the same way whether or not there is one** when GitHub's keys can't be read, so neither the answer nor how long it takes says one is here.
- **Must hold GitHub's keys for at most an hour, and ask for them again at most once a minute for a key that isn't among them**, since anyone can name one.
- **Must ask GitHub, in the CLI, for a token whose audience is the remote's origin, and again before each runs out**, since one lasts 5 minutes and a push can take longer (rationale). `SELFIE_TOKEN` goes ahead of it.
- **Must say what a job lacks before it asks the remote anything**, with `no-job-token`: the permission `id-token: write`, or an event that's taken.

## Private projects

Source of truth: `isPublic`, `seenBy`, `viewing`, and `visibleProject` in `ui/src/worker/app.ts`, `ui/src/worker/held.ts`, `mayView` in `ui/src/worker/login.ts`, `ui/src/worker/passes.ts`; tests in `ui/test/workerd/cloud.workerd.test.ts` and `ui/test/worker-projects.test.ts`.

- **Must treat a project listed in `PRIVATE_PROJECTS` as private, whatever GitHub says and even if it's listed in the Worker's code too, and never ask GitHub whether it is, but for someone signed in whom it says can read it** ([Who can do what](#who-can-do-what), `docs/specs/cloud.md` → Projects). One whose repository goes public stays hidden until it's listed in the Worker's code instead. **Must treat one that only the registry lists, as private, the same way** (`docs/specs/cloud.md` → The registry), until its row says otherwise.
- **Must take whether any other project is public only from GitHub, by the `private` field of the repository with its numeric ID**, asked with an installation token, and apply it to all the project's renders, past ones included, so a repository going public shows its earlier renders, as it does its Git history, and going private hides them all again.
- **Must fail closed.** A repository not known to be public counts as private, whatever else is known of it. **Must hold GitHub's answer for at most 5 minutes**, by the clock once GitHub has answered or hasn't, asking again once it's 2 minutes old, so GitHub failing for less than about 3 minutes hides nothing, and 2 seconds after it wouldn't say if no answer is held.
- **Must answer 404 to someone who can't see a project, identical to a project that doesn't exist, before anything else is said of the request**, a redirect to the name it's listed under included, and an error in finding out who's asking or what they may do too, so a response never reveals that a private repository uses Selfie. **Must ask the auth adapter who sent a request just as often when there's no such project**, since it limits how often one address may ask, and anyone can see when theirs has run out. **Must refuse anyone exactly 3 seconds after starting to ask whether they may see it, or 6 for someone with a session cookie, good or not, whether or not there's a project, and on the sync routes and a built Storybook's origin too, letting in nobody who isn't known by then to be allowed** (rationale). **Must give a refusal and a redirect the headers a page has**, `Cross-Origin-Opener-Policy` and `Cache-Control: no-store` among them (rationale). A page's 404 offers signing in, back to the same path, whether or not there's a project.
- **Must answer any request under `/:owner/:repo` or to `/account`, whatever its method, and any visit to `/new`, that a browser says another site sent, another host of `selfie.dev` included, by `Sec-Fetch-Site`, with one page that opens the same address again from here, before anything is looked up**, the same whatever is there and whoever asks. Source of truth: `arriving` in `ui/src/worker/app.ts`. A browser too old to say is let on.
- **Must keep that a session may view a project for only as long as GitHub's answer holds, in a signed `__Host-` cookie good only for that project and with that session's own cookie**, so a page's images don't each ask the auth adapter (rationale). It never says who may decide, which is asked every time.
- **Must open a private project's built Storybook only by a link with a signed pass in its path, good for that one build of that one project, for 1 to 2 hours**, since no session cookie reaches a Storybook's origin (rationale). Whoever has the link can open it until then. A pass that has run out is 410, and says to reload the review page; any other is 404. **Must give a pass only to someone let in for who they are, never because the project was public**, so one made private in the middle of a request gives them a link that no longer opens.
- **Must serve each built Storybook, public ones included, from an origin no other build has** (`docs/specs/cloud.md` → Origins), so one's code, which is whatever its branch has, can't read what another stored or the address of its page, whose pass opens it (rationale).
- **Must refuse a service worker's script on a built Storybook's origin, to every project, public ones included**, since it would go on running after the link that opened it ran out. **Must send every built Storybook's file with `Vary: Service-Worker`**, so a browser asks before it makes one of a script it has cached (rationale). Stories that need one, such as those that use MSW, don't run live here.
- **Must sign the cookie and the passes with keys made from `AUTH_SECRET`, one for each purpose**, so neither is good as the other.
- **Never name a private repository in this repository.** `docs/specs/cloud.md` → Projects says where it's listed instead.

## Future

**Scope: github-access** is what's left for a service with other people on it.

### GitHub App

- **Must integrate with GitHub through one GitHub App, never an OAuth app or personal access tokens.**
- **Must create a project only for a repository the app is installed on.** A project exists because a repository owner chose to install the app.
- **Must identify a project by its repository's numeric ID, never its owner or name**, so a rename or transfer keeps the project, and recreating a name can't inherit another repository's renders (rationale). The ID is the project identifier in `docs/specs/store.md` → R2 adapter.
- **Must request only the permissions a built scope uses**, starting from what repository access checks need, since a repository owner approves every permission at install.
- **Must keep the app's private key, client secret, and webhook secret only in Worker secrets**, and users' GitHub tokens only on the server, never in the browser.
- **Must verify every webhook's signature before acting on it.**

### Who can do what

- **Must give the operator no access that GitHub doesn't**: `SELFIE_WRITER_TOKEN` goes once the CLI signs in, and what an operator does to a project, such as pausing it, shows none of its contents.
- **Must drop what's held of a repository, and of anyone's access to it, on any webhook about it.** Webhooks only shorten the 5 minutes, since they don't cover every change (rationale).

### Serving images

- **Never give an image a direct R2 URL.** Every image is served by the Worker after an access check, and the bucket issues no presigned URLs. Its public URLs are already off ([Who can do what](#who-can-do-what)).
- **Never treat an image hash as a secret**, since anyone holding an image can compute it. Access depends on who is asking and which project they ask about, which is still never a question to the auth adapter per image ([Who can do what](#who-can-do-what)).
- **Must serve images with `Cache-Control: private`, for public repositories too**, since a repository can become private and a shared cache would keep serving it.
- **Must serve images with `X-Content-Type-Options: nosniff`, and a type read from their first bytes**, since the cloud doesn't read a file's body (`docs/specs/sync.md` → What a store takes).
- **Must rate-limit anonymous requests**, since anyone can make them and each one costs an R2 read.

### Records from a page

- **May keep what a cloud page worked out of a pair from someone who may decide**, by changing only `PUT /api/derived/...`'s access check, so a pair nobody pushed is worked out once ([Who can do what](#who-can-do-what)).

### Signing in

- **Must sign the CLI in through the GitHub App's device flow**, which is an opt-in setting on the app, for what the same person may do in a browser.

### CI uploads

- **Must end upload tokens** once every hosted repository's workflow uses its job's own ([CI uploads](#ci-uploads)): the quickstart skill sets a workflow up with `id-token: write` and no secret, and `SELFIE_UPLOAD_TOKEN` and every `SELFIE_UPLOAD_TOKEN_<repository id>` go.

### Pull requests from forks

- **Must give a fork's pull request only what read access gives**: its author can read the repository's renders as anyone with read access can, and can't upload or approve.
- **Must fail a fork's pull request's render check until a maintainer approves running the render pass.** Nothing from the fork is stored before that.

**Later:** a fork's pull request could keep its changed renders somewhere like Actions artifacts until a maintainer accepts them.

### Open questions

A batch isn't uploaded until GitHub has its commit (`docs/specs/sync.md` → What a store takes), so anonymous viewers see no unpushed work.

- **Running an approved render pass.** Decide how a maintainer approves it and how it runs, since it executes the fork's code and needs a token to upload. GitHub's docs don't say whether a fork's `pull_request` batch can get an OIDC token, and `pull_request_target` runs with write access even from a public fork, so both need testing. The fork's code could forge its screenshots, so its batch must stay subject to normal approval. It would also be the one uploader without write access, so it must not reach the project's images through the route that takes a client's hash on trust: it could plant a false picture under the hash of an image that hasn't been rendered yet.
- **Reading code for `change-grouping`.** That scope sends code diffs to a Meta model, which means private code leaves GitHub. Decide how a repository owner consents.
