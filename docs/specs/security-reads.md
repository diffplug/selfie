# Security: who can read

> - Read `docs/specs/security.md` first: it says what private data is, and who the attacker is.
> - Owns the audited checks on every way the service answers a request about a project. `docs/specs/access.md` owns the behavior they hold.

## Project boundary

| Guarantee | Pinned by |
|---|---|
| **Nobody gets anything of a private project but its own CI, whoever GitHub says can read its repository, and the operator's token in those listed with the Worker**, on a page, a review route, or a sync route. | `ui/test/github.test.ts`, `ui/test/workerd/cloud.workerd.test.ts` |
| **Everyone else gets the answer a project that doesn't exist gives.** | `ui/test/workerd/cloud.workerd.test.ts` |
| **Only GitHub's own word makes a project public**, not knowing makes it private, and one listed as private always is. | `ui/test/github.test.ts`, `ui/test/workerd/cloud.workerd.test.ts` |

- **FAIL IF** `P1` a route on the review origin reads a project's store, or says anything of a project, before `visibleProject` or `accessOf` in `ui/src/worker/app.ts` has let the request through, but for the operator's rewind, which may say only whether the registry lists a project, how much its database held, and how the rewind went (`docs/specs/cloud.md` → Rewinding a project), and only once `SELFIE_OPERATOR_TOKEN` has matched, without which it answers as no route does, and for `/new`, which `P33` covers; or `findProject` or `open` there answers about a project the token can't view.
- **FAIL IF** `P3` a project listed as private, in `PRIVATE_PROJECTS` or, if nothing else lists it, in the registry, can read as public, or a request can make the Worker ask GitHub whether it is, but one from someone signed in whom GitHub says can read it, to refuse them if it isn't private; any other project can read as public on anything but GitHub's `private: false` for the repository with its listed numeric ID; an error, a timeout, a missing field, or another repository under its name reads as public; or an answer is held more than 5 minutes after it was asked for. Inspect `isPublic` in `ui/src/worker/app.ts` and `ui/src/worker/github.ts`, and `ui/src/worker/held.ts`.
- **FAIL IF** `P4` a credential, pass, hash, batch ID, or path for one project reads or writes another's: an upload token taken outside its own project, a missing or empty token secret that matches something, a D1 or R2 lookup not bound to the project the access check was about, or anything cached in the Worker's memory shared between projects.
- **FAIL IF** `P5` the writer's token, the operator's token, or an upload token is compared other than by digest in constant time, or accepted anywhere but an `Authorization` header.
- **FAIL IF** `P31` a GitHub Actions token is taken with any part of it unchecked: its RS256 signature by a key read from GitHub's own address, its issuer, the times it's good for, this service's own origin as its one audience, and what started its job, which must be in `UPLOAD_EVENTS`, or that list has an event that can run code nobody with write access has pushed, merged, or queued to merge; it does more than view, upload, and have a project answer to the name GitHub says its repository has now, in any project but the one with its `repository_id`; or being unable to check one is answered differently for a project that exists. Inspect `ui/src/worker/actions-tokens.ts` and `jobOf` in `ui/src/worker/app.ts`.

**Nobody who can't see a project can tell whether it exists**, from what the service answers, how long it takes, or what a visitor's browser gives away. What's accepted instead is in `docs/specs/security.md` → What isn't defended.

- **FAIL IF** `P2` **the answer differs:** a request for a project it can't see gets another status, headers, cookies, body, or redirect than the same request for one that doesn't exist, but for an error code and what the request itself said. That includes a former name, other capitals, an escaped path, and GitHub, the auth adapter, or the project's database failing.
- **FAIL IF** `P34` **the time differs:** a refusal comes sooner or later for a hidden project than for a missing one, by anything done to find out whether it's public, who's asking, or what they may do.
- **FAIL IF** `P35` **a limit of the asker's own differs:** requests for a hidden project use up a limit on the asker's address, account, or session, such as the auth adapter's for one address, and requests for a missing one don't, or the reverse. GitHub's hourly limit on an installation of the App belongs to the project's owner, so it isn't one of these.
- **FAIL IF** `P36` **another site can ask through a visitor:** a request under `/:owner/:repo`, whatever its method, or a visit to `/new`, that `Sec-Fetch-Site` says another site sent, another host of `selfie.dev` included, is answered with anything but the page `arriving` in `ui/src/worker/app.ts` gives, or after anything is looked up.

## Sessions and links

| Guarantee | Pinned by |
|---|---|
| **The cookie that says a session may view is worth nothing without that session**, and nothing at all for deciding. | `ui/test/workerd/cloud.workerd.test.ts` |
| **A private built Storybook opens only by a link to that one build, for at most 2 hours.** | `ui/test/workerd/cloud.workerd.test.ts`, `ui/test/worker-projects.test.ts` |
| **No built Storybook shares an origin with another.** | `ui/test/workerd/cloud.workerd.test.ts`, `ui/test/worker-projects.test.ts` |

- **FAIL IF** `P6` `mayView` in `ui/src/worker/login.ts` lets a session view a project its account wasn't let view by GitHub's answer of at most 5 minutes ago; the view cookie is good for another project, with another session's cookie or none, or after that answer has run out; or a decision rests on it.
- **FAIL IF** `P32` someone signed in views or decides on anything but what GitHub says of that project's own repository, asked with its installation token, for the account whose numeric ID the adapter gives their session: an answer about another ID is taken, deciding takes less than `write`, `read` counts where GitHub didn't say that very repository is private, an error lets anyone in, or an answer is held more than 5 minutes after it was asked for or for another project; or `SELFIE_WRITER_TOKEN` is taken in a project of the registry. Inspect `accessOf` in `ui/src/worker/github.ts`, `ui/src/worker/held.ts`, and `accessOfPerson`, `viewerOf`, and `accessOf` in `ui/src/worker/app.ts`.
- **FAIL IF** `P7` a Storybook's origin serves a file of a project not known to be public without a pass `check` in `ui/src/worker/passes.ts` calls good; a pass is good for another build, project, or purpose, or for more than 2 hours after it was issued; or a pass is given to a request that couldn't see the project.
- **FAIL IF** `P8` `ui/src/worker/passes.ts` signs with a key a caller can know or choose, checks a signature other than in constant time, or acts on a pass's time before its signature is checked.

## Adding a project

| Guarantee | Pinned by |
|---|---|
| **Only an administrator of a repository, whom the operator has invited, can add it**, and adding one tells nobody else that it's there. | `ui/test/github.test.ts`, `ui/test/workerd/cloud.workerd.test.ts` |

- **FAIL IF** `P33` a project is added, or `/new` says anything of a repository but what the request itself said, for anyone but an account that `invitations` in Postgres says is invited, and that GitHub says has `admin` in that very repository, by the numeric ID the adapter gives their session; a private repository is added as public; a project is renamed for anyone but such an admin of its repository, by its numeric ID, or that repository's own job (`P31`), or to any name but what GitHub says that ID has; the refusals for one that isn't there, isn't theirs, or doesn't have the App differ, or come sooner for one than another; or the Worker's role can invite an account, change a project's row but by `rename_project`, which changes only its name and owner, what it was called before, and when it took the name it has, always to the moment it's called, or delete one but by `forget_project`, 5 days after its deletion was asked for. Inspect the `/new` routes in `ui/src/worker/app.ts`, `administered` in `ui/src/worker/github.ts`, `ui/src/worker/sign-ups.ts`, `ui/migrations/`, and `ui/scripts/runtime-role.mjs`.

## Browsers and caches

- **FAIL IF** `P9` an answer holding a project's data could be kept by a shared cache: it has no `Cache-Control`, or one without `private` or `no-store`.
- **FAIL IF** `P10` another site's page can read a project's data with a viewer's cookies: any CORS header is sent, `pageHeaders` in `ui/src/server/app.ts` is missing from a review route or page, or its framing, embedding, or referrer protections are loosened.
- **FAIL IF** `P11` a built Storybook can be served from the review origin, or from an origin that serves any other build, of its own project or another's; or a session cookie can reach a Storybook's origin; or a built Storybook, a public project's included, can register a service worker there, or otherwise learn the address of another project's page, or of another build's.
