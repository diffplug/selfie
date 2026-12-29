# Security

> - See `docs/specs/glossary.md` for project, batch, image, and store.
> - Owns what private data is, who is trusted with it, what isn't defended, and the gaps we know of. The promise is one thing: **private data stays private.**
> - Defers every mechanism to the spec that owns it, `docs/specs/access.md` first, and every audited check to `docs/specs/security-reads.md` and `docs/specs/security-custody.md`. `docs/specs/security-audit.md` owns how they're audited.

## Private data

**Private data is everything the service holds about a project that's listed as private, in `PRIVATE_PROJECTS` or the registry, or whose repository GitHub doesn't say is public:** its images, built Storybooks, batches, story names, decisions, commits, branches, and pull request titles, and that it exists at all, its owner and name included. Also private, whichever project they concern: every token, key, and session, the contents of `PRIVATE_PROJECTS`, and the email of anyone who has signed in.

A repository's numeric ID isn't private (`docs/specs/cloud.md` → Projects).

## The attacker

They can send any request to any of the Worker's origins, sign in with a GitHub account of their own, read this public repository, its workflow logs, and its artifacts, open a pull request here, and have code of theirs run as another project's built Storybook. They may hold another project's upload token, or a link that has run out.

## Who is trusted

| Who | With what |
|---|---|
| Whoever GitHub lets read a private repository | That project's data, and decisions in it if they can write to the repository (`docs/specs/access.md` → Who can do what) |
| The operator, `nedtwigg` | Every project's data, by what they hold on Cloudflare, and by `SELFIE_WRITER_TOKEN` in those listed with the Worker |
| A project's CI | Its own project's data, by its upload token or its GitHub Actions job's own (`docs/specs/access.md` → CI uploads) |
| Whoever can merge to `main` here | Everything, since a release deploys `main` |
| Cloudflare | Everything the Worker stores and logs |
| Neon | Sign-in's users, emails, and sessions, which GitHub accounts are invited or have asked to be, and each registered project's owner and name, private ones included (`docs/specs/cloud.md` → The registry), and nothing else of any project's |
| Backblaze | The nightly copies of each registered project's database, private ones included, and of the registry, for up to about 31 days, and no image (`docs/specs/cloud.md` → Nightly copies) |
| GitHub | Who may see a repository, and write to it, which repository's job an upload is from, and each commit's status |

**Never give `selfie-bot` access to anything private**, `diffplug/selfie-embargo` and any private repository hosted here included, or a place in the organization or a team that has it. Its token is in workflows a stranger can start, with an agent that reads what they wrote, so whatever it can read, they may be able to. Nothing checks this: it's a setting on GitHub that the audit can't see.

## What isn't defended

- **Someone who may see a project showing it to someone else**, a link to a private built Storybook included, which opens for anyone until it runs out (`docs/specs/access.md` → Private projects).
- **What a browser already has.** Images and built Storybooks stay in the cache of a browser that was allowed them, after a sign-out too.
- **The first 5 minutes after a repository goes private**, after someone loses their access to it, or after a session ends anywhere but in its own browser (`docs/specs/access.md` → Private projects).
- **That a project listed in the Worker's code is hosted here.** That list is public, so if its repository goes private, its name is known. Everything else about it is private.
- **Someone using up GitHub's hourly limit for one installation of the App.** Asking GitHub what each account may do spends it, and until it resets, that owner's projects can stop loading. Only a project that exists spends it, so if the owner also has a public project here, whoever did it can tell whether a private one they guessed the name of exists. They learn nothing else about it.
- **A built Storybook sending its own files away.** It's the project's own code.
- **A project's own machines.** `selfie pull` puts its images on them (`docs/specs/cli.md` → Commands).
- **A malicious release of a dependency we build, deploy, or run with.** We minimize production dependencies and are careful about accepting new versions of dependencies and their transitives, but it isn't practical to keep all third-party code out of every security-critical path.

## Known gaps

Gaps we mean to close, and not accepted risks. The first must be closed before anyone else's project is hosted.

- **Nobody can delete their own account**, whose row holds their email (`docs/specs/access.md` → Signing in).
- **Uninstalling the GitHub App erases nothing**, so someone who does that without deleting their project leaves its data here (`docs/specs/cloud.md` → Projects whose App is gone).
- **`SELFIE_WRITER_TOKEN` opens every project listed with the Worker**, whatever GitHub says, until the CLI signs in (`docs/specs/access.md` → Signing in). It opens none in the registry.
- **Whoever can push a branch, or whose package a workflow's build runs, can use its project's upload token, or its job's** (`docs/specs/access.md` → Who can do what, CI uploads), so they can read that project's data, upload made-up images for any of its commits, and so turn a `selfie` status green with nothing reviewed. They can't record a decision. A fork's pull request has no token, and its code must never run where one is (`docs/specs/access.md` → Open questions).
- **Built Storybooks are different origins, but one site**, until `selfieusercontent.com` is on the Public Suffix List, so one's code can set cookies that another's page is sent with, and a browser may run both in one process. The Worker reads no cookie there.
- **Workers Logs may keep a request's own address beside each line the Worker logs**, its owner and name included, for 3 to 7 days (`OPERATIONS.md` → Logs), though the line itself leaves them out. Only the operator and Cloudflare can read them.
- **The deploy token can read every project's D1 and R2** (`OPERATIONS.md` → Secrets and settings), so a dependency that takes over the deploy job can too.
- **The audit's agent and the step that files its findings share a job** (`docs/specs/security-audit.md` → Embargo), so an agent turned by what it reads, or a dependency its checks run, could reach the filing token's step, change the verdict, or send what was found somewhere public. That token writes issues in one repository, and reaches no project's data.
