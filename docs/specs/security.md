# Security

> - See `docs/specs/glossary.md` for project, batch, image, and store.
> - Owns what private data is, who is trusted with it, what isn't defended, and the gaps we know of. The promise is one thing: **private data stays private.**
> - Defers every mechanism to the spec that owns it, `docs/specs/access.md` first, and every audited check to `docs/specs/security-reads.md` and `docs/specs/security-custody.md`. `docs/specs/security-audit.md` owns how they're audited.

## Private data

**Private data is everything the service holds about a project whose repository GitHub doesn't say is public:** its images, built Storybooks, batches, story names, decisions, commits, branches, and pull request titles, and that it exists at all, its owner and name included. Also private, whichever project they concern: every token, key, and session, the contents of `PRIVATE_PROJECTS`, and the email of anyone who has signed in.

A repository's numeric ID isn't private (`docs/specs/cloud.md` → Projects).

## The attacker

They can send any request to any of the Worker's origins, sign in with a GitHub account of their own, read this public repository, its workflow logs, and its artifacts, open a pull request here, and have code of theirs run as another project's built Storybook. They may hold another project's upload token, or a link that has run out.

## Who is trusted

| Who | With what |
|---|---|
| The writer, `nedtwigg` | Every project's data, as the operator and as the one account that signs in |
| A project's CI | Its own project's data, by its upload token |
| Whoever can merge to `main` here | Everything, since a release deploys `main` |
| Cloudflare | Everything the Worker stores and logs |
| Neon | Sign-in's users, emails, and sessions, and no project's data |
| GitHub | Who may see a repository, and each commit's status |

## What isn't defended

- **Someone who may see a project showing it to someone else**, a link to a private built Storybook included, which opens for anyone until it runs out (`docs/specs/access.md` → Private projects).
- **What a browser already has.** Images and built Storybooks stay in the cache of a browser that was allowed them, after a sign-out too.
- **The first 5 minutes after a repository goes private**, or after a session ends anywhere but in its own browser (`docs/specs/access.md` → Private projects).
- **A built Storybook sending its own files away.** It's the project's own code.
- **A project's own machines.** `selfie pull` puts its images on them (`docs/specs/cli.md` → Commands).

## Known gaps

Gaps we mean to close, and not accepted risks. The first four must be closed before anyone else's project is hosted.

- **Every project's built Storybooks share one origin**, so one project's branch code can read browser storage another's left there. No Storybook can register a service worker there, though one a browser took before that was refused, or a script it cached before then, stays in it until its site data is cleared. A pass alone doesn't keep a private one's files from code already open on that origin, so **no private project may be hosted until each project has an origin of its own** (`docs/specs/access.md` → Serving images).
- **The writer's session and token open every project**, with no way for a project's owner to see or refuse it (`docs/specs/access.md` → Future).
- **Nothing deletes a project's data**, from D1, R2, or their backups, when its owner leaves.
- **Someone refused at sign-in leaves a row with their email behind** (`docs/specs/access.md` → Signing in).
- **How long a 404 takes can differ** between a private project and one that doesn't exist, since only the first may ask GitHub or the auth adapter.
- **Workers Logs keep the owner and name in a request's path** for 3 to 7 days (`OPERATIONS.md` → Logs). Only the operator and Cloudflare can read them.
- **The deploy token can read every project's D1 and R2** (`OPERATIONS.md` → Secrets and settings), so a dependency that takes over the deploy job can too.
- **The audit's agent and the step that files its findings share a job** (`docs/specs/security-audit.md` → Embargo), so an agent turned by what it reads, or a dependency installed before it, could reach the filing token's step, or change the verdict. That token writes issues in one repository, and reaches no project's data.
