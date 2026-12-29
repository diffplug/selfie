# Security: where private data goes

> - Read `docs/specs/security.md` first: it says what private data is, and who the attacker is.
> - Owns the audited checks on where private data and the secrets that reach it are kept, logged, sent, and handled by CI. `OPERATIONS.md` says what holds which secret.

## Storage and logs

| Guarantee | Pinned by |
|---|---|
| **No stored image or Storybook has a URL that skips the Worker.** | `preflight` in `ui/scripts/production.mjs`, on every release |
| **No log holds anything that opens private data**, nor what `PRIVATE_PROJECTS` says. | `ui/test/workerd/cloud.workerd.test.ts`, `ui/test/worker-projects.test.ts` |

- **FAIL IF** `P12` `preflight` in `ui/scripts/production.mjs` stops refusing a release when a bucket `ui/wrangler.toml` binds has an `r2.dev` URL or a custom domain, or when Cloudflare's answer can't be read; or the code presigns an R2 URL or gives anyone one.
- **FAIL IF** `P13` anything the Worker, its Tail Worker, or `selfie-backup` logs could hold a token, a cookie, a Storybook pass, the contents of `PRIVATE_PROJECTS`, a Backblaze key, a registered project's name, or an image's or file's bytes. Trace every `console` call and `logError` in `ui/src/worker/`, `ui/src/server/`, and `ui/src/backup/`, thrown errors' messages and causes included.
- **FAIL IF** `P14` a point written to the usage dataset holds more than the project ID or `shared`, activity, UTC day, request count, and CPU total, or a route serves any of it. Inspect `ui/src/worker/usage.ts`.
- **FAIL IF** `P15` the Worker answers with an error's own message or stack where it isn't one of the coded errors `ui/src/server/app.ts` and `ui/src/server/sync.ts` name.

- **FAIL IF** `P37` a registered project someone has asked to delete is answered, or takes an upload, by a Worker that has read the registry since, or is in a nightly copy made since; or once `eraseDue` in `ui/src/worker/deletions.ts` has taken it out of the registry, anything is left of its Durable Object's database or under its R2 prefix, but for what Cloudflare can restore for 30 days.

## Leaving the service

- **FAIL IF** `P16` the Worker sends a project's data anywhere but the viewer who asked, `api.github.com`, and that project's own D1 or Durable Object and R2, but for the owner and name that the registry in Postgres holds, and the nightly copies of both that `selfie-backup` keeps in its one Backblaze bucket; or tells GitHub more than a commit's status, on that project's own repository.
- **FAIL IF** `P30` `selfie-backup` can be asked for anything from the internet; sends what it reads anywhere but B2's own API and the upload URLs that gives it, and how a night went to Postgres; or keeps a copy that isn't locked without counting it as failed. Or `ui/scripts/backblaze.mjs` gives its key more than `writeFiles` and `readFileRetentions` on that one bucket, or anything else is given that key. Inspect `ui/src/backup/`, `ui/wrangler.backup.toml`, and that script.
- **FAIL IF** `P17` a review page can load a script, style, font, image, or frame from, or send data to, any origin but its own and built Storybooks', under `STORYBOOK_SITE`.
- **FAIL IF** `P18` `selfie push` or `selfie pull` can send a token, or a project's data, anywhere but the remote named by `--remote` or `SELFIE_REMOTE`, over a redirect included, but for what a GitHub Actions job asks GitHub for its own token with, sent only over https to the address the runner gives; or asks for one that's good at any server but that remote. Inspect `cli/src/sync.ts`.

## This public repository

- **FAIL IF** `P19` a repository listed in `ui/src/worker/projects.ts` isn't public: `gh api repos/<owner>/<name> --jq .private` must say `false` for each. A D1 binding in `ui/wrangler.toml` whose ID isn't listed there is a private project, and must be named nowhere here but by that ID.
- **FAIL IF** `P20` a workflow, script, or preflight can print a secret, what `PRIVATE_PROJECTS` says, or a project's data to a workflow log, a step summary, an artifact, a cache, or a public issue.
- **FAIL IF** `P21` `CLOUDFLARE_API_TOKEN` or `DATABASE_URL` reaches a workflow step but those of `app-production.yml` that need it, or a job's or workflow's `env`; or the client's build in `ui/scripts/production.mjs` runs with the token in its environment.
- **FAIL IF** `P22` a GitHub environment holding a production secret admits any ref but `main`: `gh api repos/diffplug/selfie/environments/<name>/deployment-branch-policies` for `app-production` and `security-audit`. Or the branch ruleset on `main` isn't active, in `gh api repos/diffplug/selfie/rulesets`.
- **FAIL IF** `P23` a workflow that runs on another person's pull request, issue, or comment, or one of `tend`'s, can reach any secret but `TEND_BOT_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, and the job's own `GITHUB_TOKEN`; enters any environment but `tend`; may write `id-token`; or calls another workflow, which enters environments of its own. What `selfie-bot`'s account can read isn't this rule's (`docs/specs/security.md` → Who is trusted). Pinned by `scripts/security-audit.test.mjs`.
