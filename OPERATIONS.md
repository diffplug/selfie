# Operations

Selfie has three deployments, the site and the app in Cloudflare account `0a95e814ccf2b6a95d2dc3bea0a4a2b4`:

| What | Where | Source | Deployed by |
|---|---|---|---|
| The landing page | `selfie.dev`, Pages project `selfie-landing` | `site/` | `.github/workflows/site.yml`, on every push to `main` that touches `site/` |
| The npm package | `selfie.dev` on npm | `cli/`, `store/`, `render/`, `ui/` | `.github/workflows/npm-release.yml`, on a `vX.Y.Z` tag |
| The app | `app.selfie.dev`, Worker `selfie-app`, with each built Storybook on a subdomain of `selfieusercontent.com` and a redirect from `hackathon.selfie.dev` | `ui/`, `store/` | `.github/workflows/app-production.yml`, run by hand, then tagged `app/YYYY-MM-DD` |

`lib.selfie.dev`, `kdoc.selfie.dev`, and `pydoc.selfie.dev` belong to the earlier library ([diffplug/selfie-lib](https://github.com/diffplug/selfie-lib)), on their own Pages projects. Never move them here.

The app keeps its product data in three places, and copies some of it to a fourth, Backblaze ([Nightly copies](#nightly-copies)):

- **D1:** one database per project, `selfie-project-<repository id>`, bound in `ui/wrangler.toml`. A project sets up its own schema on first use.
- **R2:** bucket `selfie-blobs`, one prefix per project (`docs/specs/store.md` → R2 adapter). A project's D1 lists the images it holds, so never delete their bytes without their rows (`docs/specs/store.md` → Storage).
- **Postgres on Neon:** sign-in, and the registry of projects, through pgstencil, reached by the Worker through an uncached Hyperdrive. Its schema is `@pgstencil/auth`'s migrations and `ui/migrations/`, both listed in `ui/pgstencil.json`.

## Releasing

- **The site:** merge to `main`. The workflow tests the built site locally, runs `pnpm run deploy` in `site/` to build and publish `site/dist/`, and tests `https://selfie.dev`.
- **The npm package:** on a branch, move what's under `## [Unreleased]` in `CHANGELOG.md` into a new `## [X.Y.Z] - YYYY-MM-DD` below it, and merge that pull request. Then, as an admin, tag the merge commit and push the tag, which runs **npm release**:

  ```sh
  git fetch origin && git tag -a vX.Y.Z -m "selfie.dev X.Y.Z" origin/main && git push origin vX.Y.Z
  ```

  What it checks before it stages the package is `docs/specs/cli.md` → Package. It only stages it, so to publish, approve it with your 2FA: on the package's page on npmjs.com, or with `npm stage list selfie.dev` and `npm stage approve <stage-id>`. A failed run publishes nothing: fix it, delete the tag (`git push origin :vX.Y.Z`, as an admin), and tag again. To build the package on a laptop instead, `pnpm build:ui && pnpm npm-package <version> <dir>`.
- **The app:** every push to `main` that touches the app runs its tests. To release, run **App production release** from the Actions tab on `main`, or `gh workflow run app-production.yml --ref main`. It checks the Hyperdrive, the Worker's secrets, that no bucket has a public URL, and that built Storybooks' subdomains resolve, applies the Postgres migrations, deploys, and then checks the live origins with `ui/scripts/production.mjs smoke`. When they pass, it tags the commit it deployed (`docs/specs/cloud.md` → Releases). If only the tag job failed, rerun it alone, and it makes the same tag. Migrations are append-only and run before the new Worker serves, so the Worker that's live during a release must work with the new schema.

From a laptop, the same steps are `node ui/scripts/production.mjs preflight|deploy|smoke`, with the environment the workflow sets. That skips the security audit, so run it first (`docs/specs/security-audit.md` → Running it by hand).

### Resetting a project store

A release that changes the store's schema version (`docs/specs/renders.md` → Schema) changes both D1 and the CLI's SQLite schema, and a store that no migration brings to this version is refused until it's reset (`docs/specs/renders.md` → Changing the schema). Version 1 held hashes, SHAs, and batch IDs as bytes, and made every table `STRICT`. Version 2 replaced rejections with undoing an approval, as `decisions.undone`. To keep published batches and approvals, use a machine that still has their local store and the previous CLI.

1. Take the old Worker offline. Run the SQL below on each project D1 database, then deploy the new Worker. The reset discards batch history, decisions, the names they share, and image and built Storybook metadata. The Worker recreates the tables on first use. The image and Storybook bytes in R2 can be reused.
2. Once the new Worker is serving, use the **previous CLI and its intact local store** to run `selfie push <batch-id>` for each finished, clean batch you want to republish. Use credentials with decision permission to include decisions. A push made before the D1 reset would be erased by step 1.
3. After those pushes succeed, stop local Selfie processes and run the same SQL on each affected `$SELFIE_HOME/<slug>/store.db` (default `~/.config/selfie/<slug>/store.db`). Then use the upgraded CLI. To restore published decisions reachable from HEAD, run `selfie pull`. Run `selfie review` to record a fresh local batch. If all old batch history is disposable, skip step 2.

```sql
DROP TABLE IF EXISTS decisions;
DROP TABLE IF EXISTS renders;
DROP TABLE IF EXISTS commit_parents;
DROP TABLE IF EXISTS render_batches;
DROP TABLE IF EXISTS commits;
DROP TABLE IF EXISTS images;
DROP TABLE IF EXISTS built_storybooks;
DROP TABLE IF EXISTS built_storybook_files;
DROP TABLE IF EXISTS environments;
DROP TABLE IF EXISTS stories;
DROP TABLE IF EXISTS actors;
DROP TABLE IF EXISTS schema_version;
DROP TABLE IF EXISTS note_messages;
DROP TABLE IF EXISTS note_waiters;
DROP TABLE IF EXISTS note_sessions;
DROP TABLE IF EXISTS notes;
```

The notes tables only matter locally, where no CLI reads them any more, and D1 never had them. The table reset preserves `render_keys`, whose old batch IDs may refer to discarded batches. Deleting the whole `store.db` also deletes the render keys.

### Deleting R2's diff images

Once, after the app is deployed from a `main` that includes [#120](https://github.com/diffplug/selfie/pull/120). Until then, each project in R2 holds a diff image and a `PixelDiff` for every pair a push sent, at `projects/<repository id>/diffs/<current>/<golden>.png` and `.json`, which no Worker since reads or writes. Each pair's record is at `projects/<repository id>/derived/`, and stays. No D1 row refers to anything under `diffs/`, so its bytes go alone.

1. Check that nothing live reads it. The newest `app/YYYY-MM-DD` tag must include #120, and the code it deployed must name no `diffs/` key:

   ```sh
   git fetch origin --tags
   tag=$(git tag --list 'app/*' --sort=-creatordate | head -1)
   git merge-base --is-ancestor "$(gh pr view 120 --json mergeCommit -q .mergeCommit.oid)" "$tag" && echo "includes it"
   git grep -n '"diffs/\|`diffs/' "$tag" -- store/src ui/src
   ```

   The last command prints nothing. A `selfie push` from 0.1.0 still asks for `diffs/needed`, which answers `not-found`, so it writes nothing there either.
2. Signed in to Wrangler as an account admin (`pnpm --dir ui exec wrangler login`), since the deploy token only reads R2, add a rule for each project that expires everything under its `diffs/`:

   ```sh
   for id in $(pnpm --dir ui exec wrangler d1 list --json | jq -r '.[].name | select(startswith("selfie-project-")) | ltrimstr("selfie-project-")'); do
     pnpm --dir ui exec wrangler r2 bucket lifecycle add selfie-blobs "delete-diffs-$id" "projects/$id/diffs/" --expire-days 1 --force
   done
   ```

   The trailing `/` keeps each rule to `diffs/`, and away from `derived/` and the images. R2 applies a rule within a day or so of adding it.
3. Once **R2 → selfie-blobs → Objects** in the dashboard shows nothing under any `projects/<id>/diffs/`, remove the rules, so none outlives its reason: `wrangler r2 bucket lifecycle list selfie-blobs` names them, and `pnpm --dir ui exec wrangler r2 bucket lifecycle remove selfie-blobs --name delete-diffs-<id>` removes each.

### Giving each project its own upload token

Once, to release a `main` whose Worker reads only `SELFIE_UPLOAD_TOKEN_<repository id>`, so seed each with the shared `SELFIE_UPLOAD_TOKEN` first, and no repository's CI breaks at the release:

1. Give every project the shared token, which the live Worker ignores. It's kept in `~/.config/selfie-cloud/upload-token`, or in the password manager. Without these, `preflight` stops the release before it deploys anything:

   ```sh
   for id in 1442175397 1445291541 1183663019 1447790929; do
     tr -d '\n' < ~/.config/selfie-cloud/upload-token | pnpm --dir ui exec wrangler secret put "SELFIE_UPLOAD_TOKEN_$id"
   done
   ```

2. Run **App production release**. Every repository's CI uploads as it did.
3. Delete the old secret, which nothing reads now: `pnpm --dir ui exec wrangler secret delete SELFIE_UPLOAD_TOKEN`.
4. Give each repository a token of its own, as [Secrets and settings](#secrets-and-settings) says: `diffplug/dormouse` (`1183663019`) first, then `diffplug/selfie` (`1442175397`), `diffplug/selfie-sandbox` (`1445291541`), and `diffplug/pridm` (`1447790929`).
5. Push a commit to each, and check its `selfie` status. Then delete `~/.config/selfie-cloud/upload-token` and the shared token's password manager entry.

### Setting up the npm package

Done once:

1. The package is unscoped, so it belongs to whoever publishes it first. npm only lets a package that exists trust a workflow, so publish the first version by hand, as `0.0.1`: build it as above, then `npm login` and `npm publish` in that directory. For the few minutes it takes to process a new package, the registry lists a `0.0.0-stage` placeholder of its own as `latest`, and that version stays listed. It refuses a publish of that version.
2. In the package's settings on npmjs.com, add a trusted publisher: GitHub Actions, `diffplug/selfie`, workflow `npm-release.yml`, environment `npm-production`, with neither **Allow npm publish** nor **Allow npm dist-tag**, so it can only stage.
3. Create the GitHub environment `npm-production`, limited to tags matching `v*`.

### Setting up release tags

Done once. Only an admin may create, move, or delete a tag, except that the `selfie-tagger` App may create `app/` tags.

1. Create a GitHub App in the `diffplug` organization named `selfie-tagger`, with no webhook and only **Contents: Read and write** on repositories, install it on `diffplug/selfie` alone, and generate a private key.
2. Create the GitHub environment `app-release-tag`, with the App's values in [Secrets and settings](#secrets-and-settings). Keep the key in the password manager, and delete the downloaded file.
3. Set the tag rulesets to these, where admin is the repository role `5`, and `<APP_ID>` is the App's numeric **App ID**, on its settings page:

   | Ruleset | Tags | Refuses | Except to |
   |---|---|---|---|
   | `Tag operations` | all but `refs/tags/app/**` | creation, update, deletion | an admin |
   | `App tag creation` | `refs/tags/app/**` | creation | an admin, and `selfie-tagger` |
   | `App tag history` | `refs/tags/app/**` | update, deletion | an admin |
   | `All tags` | all | creation, update | an admin, and `selfie-tagger` |

   `All tags` refuses nothing the others don't. `tend check` counts only a ruleset over every tag, with nothing excluded, as keeping `selfie-bot` off tags (#103), so it can be deleted once tend credits narrower ones. Don't let `tend check --fix` make it, since its version lets only an admin by, which locks out `selfie-tagger`. An admin's `tend check` reports SKIP for `tag-protection` and `credential-environments`, and only the bot's own run can pass them.

   `Tag operations` exists already, as ruleset `27667494`. With `gh`:

   ```sh
   gh api -X PUT repos/diffplug/selfie/rulesets/27667494 --input - <<< '{"conditions":{"ref_name":{"include":["~ALL"],"exclude":["refs/tags/app/**"]}},"rules":[{"type":"creation"},{"type":"update"},{"type":"deletion"}]}'
   gh api -X POST repos/diffplug/selfie/rulesets --input - <<< '{"name":"App tag creation","target":"tag","enforcement":"active","conditions":{"ref_name":{"include":["refs/tags/app/**"],"exclude":[]}},"rules":[{"type":"creation"}],"bypass_actors":[{"actor_type":"RepositoryRole","actor_id":5,"bypass_mode":"exempt"},{"actor_type":"Integration","actor_id":<APP_ID>,"bypass_mode":"always"}]}'
   gh api -X POST repos/diffplug/selfie/rulesets --input - <<< '{"name":"App tag history","target":"tag","enforcement":"active","conditions":{"ref_name":{"include":["refs/tags/app/**"],"exclude":[]}},"rules":[{"type":"update"},{"type":"deletion"}],"bypass_actors":[{"actor_type":"RepositoryRole","actor_id":5,"bypass_mode":"exempt"}]}'
   gh api -X POST repos/diffplug/selfie/rulesets --input - <<< '{"name":"All tags","target":"tag","enforcement":"active","conditions":{"ref_name":{"include":["~ALL"],"exclude":[]}},"rules":[{"type":"creation"},{"type":"update"}],"bypass_actors":[{"actor_type":"RepositoryRole","actor_id":5,"bypass_mode":"exempt"},{"actor_type":"Integration","actor_id":<APP_ID>,"bypass_mode":"always"}]}'
   ```

### Setting up the security audit

Done once. A release can't deploy until it's done, since it waits on the audit (`docs/specs/security-audit.md` → When).

1. Create the private repository `diffplug/selfie-embargo`, with issues on, and give nobody access who shouldn't read an unfixed vulnerability. `selfie-bot` is one of those.
2. Create the GitHub environment `security-audit`, limited to the `main` branch, with the secrets in [Secrets and settings](#secrets-and-settings).
3. Run **Security audit** by hand on `main`, and check that both domains finish. Each that isn't clean files an issue in `selfie-embargo`.

When a release is stopped, read that domain's issue, fix what it found, close it, and release again. An `INCONCLUSIVE` may only need running again.

## Logs

`selfie-app` keeps what it logs in Workers Logs (`[observability]` in `ui/wrangler.toml`), for 3 days on the Workers Free plan and 7 on Paid: in the dashboard, **Workers & Pages → selfie-app → Logs**. It doesn't keep a line for every request, only what the code logs, which is mostly errors.

Every error a person sees comes with an error code, such as `Error code: 7K3MQ9XP`, and its log line starts `Error 7K3MQ9XP:`. To find it, search the logs for the code. A server error's line has the error and its stack. A path in a line has `<owner>/<name>` in place of the repository's, and `…` for anything else that isn't one of our routes' words or an ID, since it could be private. To watch live instead, `pnpm --dir ui exec wrangler tail selfie-app`.

## Dependency updates

`selfie-bot` opens them, by `.claude/skills/dependency-update/SKILL.md`: a fix for each Dependabot alert the first night it's open, a pgstencil release the first night it's out, and routine updates every Sunday. A maintainer merges them. It needs Dependabot alerts on in the repository's settings. Leave Dependabot security updates off, since they would open the same PRs.

## Hosting costs

The app release deploys `selfie-usage` before attaching it as `selfie-app`'s Tail Worker. It has no public routes. Cloudflare account credentials control access to the dataset. Keep report files in the owner’s private archive. It writes aggregate points to Workers Analytics Engine (`selfie_worker_usage`), independently of Workers Logs. Ordinary error logging stays at its existing volume. Account access to Tail Workers and Analytics Engine is needed for deployment.

From the repository root with Python 3.11+, workspace dependencies installed, and an operator's Wrangler login:

```sh
python3 ui/scripts/project-usage.py
python3 ui/scripts/project-usage.py --month 2026-12
```

The default is Dormouse (`1183663019`). `--project <repository-id>` selects another configured database. `--archive <directory>` changes the output location. To collect unattended on a signed-in Mac, run `python3 ui/scripts/install-usage-agent.py`. This installs a private copy of the collector and its project configuration, and checks hourly for work. Re-run the installer after changing either. It uses the checkout's Wrangler installation. On another host, run the collector daily with a Cloudflare API token with Account Analytics Read, D1 Read and Workers R2 Storage Read. Keep credentials in the execution environment.

- **Daily activity.** In `~/.config/selfie-cloud/usage/<id>/days/YYYY-MM-DD.json`, D1 rows read/written, R2 object operations by status and kind, finished batches (by the renderer's finish time), renders, failed stories and reused batches. The collector reads Cloudflare's provider analytics for the completed UTC day after 03:00 UTC. Rerun `--day YYYY-MM-DD` to refresh after a late publication or analytics correction. Catch-up skips dates outside the account’s provider retention window. Database resets can also limit workload history.
- **Worker CPU.** The report sums request counts and CPU milliseconds with Analytics Engine's sample weights, by project and activity. Compare all attributed requests with Cloudflare's app-wide request count (`observedRequestCoverage`). The provider's CPU total is in **microseconds**. Coverage can differ through sampling, delivery loss or a mid-day deployment. A missing project CPU estimate is `null`. The Tail Worker's own usage is shared overhead.
- **Storage.** The inventory file for each UTC day records observation time, current D1 size, and R2 object counts and bytes under the project prefix, grouped by storage class and object kind. The collector pages through object metadata. These list operations and its D1 query also consume resources. When a machine misses days it catches up on activity and leaves the missing size observations empty. To inspect a failed run on the Mac, read `~/.config/selfie-cloud/usage/collector.log`.
- **Dollars.** `--month` totals recorded operation days, estimates D1 and R2 Standard storage from matching daily snapshots, and reports observed cost per batch and per thousand renders. Prices are USD overage rates before allowances. R2 values count GET/HEAD/PUT attempts including failures. Check coverage and days present before extrapolating; a partial month or a day missing CPU understates the full cost. For actual monthly spend, reconcile Cloudflare's invoice (plan minimum, allowances, rounding, observability and shared Workers) and the Neon **Selfie** sign-in project's compute, storage, history and transfer. Dormouse CI runner time belongs to Dormouse's GitHub account. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/) · [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [Neon pricing](https://neon.com/pricing/)

## Secrets and settings

GitHub environment `app-production`, limited to the `main` branch:

| Name | Kind | What |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | secret | The deploy token, below |
| `DATABASE_URL` | secret | The Neon migration role's direct URL (not the pooler, and not Hyperdrive) |
| `HYPERDRIVE_ID` | variable | The Hyperdrive the Worker reaches Postgres through |

GitHub environment `app-release-tag`, limited to the `main` branch, which only the tag job of `app-production.yml` enters:

| Name | Kind | What |
|---|---|---|
| `TAGGER_CLIENT_ID` | variable | The `selfie-tagger` App's Client ID |
| `TAGGER_PRIVATE_KEY` | secret | The `selfie-tagger` App's private key |

GitHub environment `security-audit`, limited to the `main` branch, which only `security-audit.yaml` enters:

| Name | Kind | What |
|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | secret | What the audit's agents run on |
| `EMBARGO_TOKEN` | secret | A fine-grained personal access token with only **Issues: Read and write**, on `diffplug/selfie-embargo` alone |

GitHub environment `site-production`, limited to the `main` branch:

| Name | Kind | What |
|---|---|---|
| `CLOUDFLARE_PAGES_TOKEN` | secret | The Pages token, below |

Repository-wide:

| Name | Kind | What |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | variable | `0a95e814ccf2b6a95d2dc3bea0a4a2b4` |
| `SELFIE_UPLOAD_TOKEN` | secret | What this repository's own CI uploads with: its project's own upload token, below, as on every repository the app hosts |

The two Cloudflare tokens are kept nowhere else. To rotate one, create a token with the same permissions, set it with `pbpaste | gh secret set <NAME> --env <environment>`, and delete the old one. Every repository-wide secret is listed in tend's `secrets.allowed` in `.config/tend.yaml`, and `uvx tend@latest check` flags any other.

The deploy token holds exactly: Workers Scripts Edit, Account Settings Read, Hyperdrive Read, D1 Read, and Workers R2 Storage Read on the account, and Workers Routes Edit, DNS Edit, and Zone Read on `selfie.dev` and `selfieusercontent.com`. The Pages token holds Pages Edit on the account, and nothing else.

Worker secrets on `selfie-app`, set with `pnpm --dir ui exec wrangler secret put <NAME>`, which `preflight` checks are all there, along with `selfie-backup`'s two ([Nightly copies](#nightly-copies)). Cloudflare can't show them again, so keep each in the password manager:

| Name | What |
|---|---|
| `AUTH_SECRET` | 32 or more random characters, for pgstencil's cookies and keys; changing it signs everyone out, and ends every link to a private built Storybook |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | The GitHub App's OAuth client, for signing in |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` | The GitHub App itself, for commit statuses, checking that a pushed commit is on GitHub, and asking what someone signed in may do |
| `SELFIE_UPLOAD_TOKEN_<repository id>` | One for each project: its CI's upload token |
| `PRIVATE_PROJECTS` | Only if a private repository is hosted: those projects, as below. `preflight` doesn't check for it |
| `SELFIE_WRITER_TOKEN` | The operator's bearer token, for `SELFIE_TOKEN` in their own `selfie push`, `pull`, and `approve`, in the projects listed with the Worker and none in the registry |
| `SELFIE_OPERATOR_TOKEN` | What rewinding a project asks for, as below. Never leave it in a shell's environment |

To give a repository its token, or a new one if it leaked, run this from the root of this repository, with that repository's ID and `<owner>/<name>`. It keeps the token in a file named for the repository, which the quickstart skill sets a repository's secret from, and never prints it:

```sh
id=<repository id> repo=<owner>/<name>
file="$HOME/.config/selfie-cloud/upload-tokens/${repo/\//-}"
mkdir -p "$(dirname "$file")" && (umask 077 && openssl rand -hex 32 | tr -d '\n' > "$file")
pnpm --dir ui exec wrangler secret put "SELFIE_UPLOAD_TOKEN_$id" < "$file"
gh secret set SELFIE_UPLOAD_TOKEN -R "$repo" < "$file"
```

Between the last two commands, and for any of its Selfie runs already under way, that repository's CI can't upload, so do it while none is running, and rerun one that failed. Keep the token in the password manager under the repository's name. No other project's token changes.

### Hosting a private repository

Never put its name in this repository, in a pull request, or in a workflow's log. `docs/specs/access.md` → Private projects says who can see it.

Only the operator's own, until `docs/specs/security.md` → Known gaps says otherwise.

1. Install the **Selfie Snapshot Testing** GitHub App on it.
2. Create its database: `pnpm --dir ui exec wrangler d1 create selfie-project-<repository id>`, and bind it in `ui/wrangler.toml` as `DB_<repository id>`.
3. Give it an upload token, as above.
4. List every private project in a file outside this repository, and set it on both Workers, the second so that its usage isn't counted as shared:

   ```sh
   file="$HOME/.config/selfie-cloud/private-projects.json"
   # [{ "id": "<repository id>", "owner": "<owner>", "name": "<name>", "defaultBranch": "main" }]
   pnpm --dir ui exec wrangler secret put PRIVATE_PROJECTS < "$file"
   pnpm --dir ui exec wrangler secret put PRIVATE_PROJECTS --config wrangler.usage.toml < "$file"
   ```

   The secret replaces the whole list, so keep the file, in the password manager too.
5. Run **App production release**, for the database's binding.
6. Signed out, check that `https://app.selfie.dev/<owner>/<name>` is the same 404 as a made-up name, and signed in as someone GitHub lets read it, that it opens.

It stays private for as long as it's in that file. If its repository goes public, move it to `ui/src/worker/projects.ts` to show it to everyone: take it out of the file, set the secret on both Workers again, and release.

### Adding a project

Whoever administers a public repository adds it at `https://app.selfie.dev/new`, once they're [invited](#inviting-someone). By hand, a row in the registry hosts a repository within a minute, with no release (`docs/specs/cloud.md` → The registry). Only the operator's own, for now (`docs/specs/system.md` → Build order). Its CI uploads with its job's own token, so its workflow needs `id-token: write`, and no secret (`docs/specs/access.md` → CI uploads).

1. Install the **Selfie Snapshot Testing** GitHub App on it.
2. As the migration role, in Neon's SQL editor and never in a workflow, with what `gh api repos/<owner>/<name> --jq '.id, .default_branch, .private'` says:

   ```sql
   INSERT INTO projects (id, owner, name, default_branch, listed_private, added_by)
   VALUES (<repository id>, '<owner>', '<name>', '<default branch>', <true or false>, 2924992);
   ```

   `listed_private` must be `true` for a private repository. Its database is made on first use.
3. Check it as the last step of hosting a private repository does. A public one opens signed out too.

Whoever administers it deletes it at `https://app.selfie.dev/<owner>/<name>/delete` (`docs/specs/cloud.md` → Deleting a project). To do it for them, as the migration role: `INSERT INTO deletions (project, asked_by) VALUES (<repository id>, 2924992);`. Never delete its row in `projects` by hand, which leaves its database and its R2 objects behind.

### Renaming a project

A registered project follows its repository's new name or owner by itself (`docs/specs/cloud.md` → Following a rename). If its CI has nothing to push, rerun its last Selfie job, or its admin gives the new name at `https://app.selfie.dev/new`. After a transfer, they first install the GitHub App where the repository is now. To do it for them, as the migration role: `SELECT rename_project(<repository id>, '<owner>', '<name>');`, with what GitHub says both are.

One listed in `ui/src/worker/projects.ts` or `PRIVATE_PROJECTS` takes the new name there, with the old one in its `formerNames`, as `owner/name` if its owner changed.

### Bringing back a deleted project

For 5 days after it was asked for, as the migration role, in Neon's SQL editor:

```sql
DELETE FROM deletions WHERE project = <repository id> AND asked_at > now() - interval '5 days';
```

It's back within a minute, with everything it had. If that deletes no row, it's too late: the Worker may have begun to erase it. `SELECT * FROM deletions ORDER BY asked_at;` says which are waiting. If the **Nightly copies** workflow says that one is late, `selfie-app`'s log says why, by repository ID.

### Pausing a project's uploads

What a registered project may upload is in `docs/specs/cloud.md` → Limits, and what one has used is at `https://app.selfie.dev/<owner>/<name>/limits`. As the migration role, in Neon's SQL editor, and good within a minute:

```sql
UPDATE projects SET uploads_paused = true WHERE id = <repository id>;
```

New commits then get a red status that says so, and what's already there stays. A batch that had begun still finishes. `false` resumes them, and rerunning a commit's job replaces its red status.

To give one project limits of its own, set any of `renders_per_month`, `files_per_month`, `stored_bytes`, and `file_bytes` the same way. `NULL` goes back to everyone's.

### Inviting someone

Someone signed in who isn't invited can ask to be, at `https://app.selfie.dev/new`. As the migration role, in Neon's SQL editor:

```sql
SELECT account_id, asked_at FROM invitations WHERE invited_at IS NULL ORDER BY asked_at;
```

`gh api user/<account id> --jq .login` says who one is, and `gh api users/<login> --jq .id` gives the ID of someone who hasn't asked. To invite them:

```sql
INSERT INTO invitations (account_id, invited_at) VALUES (<account id>, now())
ON CONFLICT (account_id) DO UPDATE SET invited_at = now();
```

Nothing tells them, so write to them. Deleting the row stops them adding more, and leaves what they've added. It goes too when they delete their account.

### Rewinding a project

This takes one registered project's database back to roughly a given time in the last 30 days, for a bad migration or bug (`docs/specs/cloud.md` → Rewinding a project). Everything recorded since then goes, decisions included, so stop its CI first. From `ui/`, with a UTC time:

```sh
SELFIE_OPERATOR_TOKEN="$(cat "$HOME/.config/selfie-cloud/operator-token")" node scripts/rewind.mjs <repository id> 2026-12-26T18:00:00Z
```

**It can land a couple of minutes before the time you give**, and so take good batches and decisions with the bad. Check the counts it prints. If too much is gone, undo it, and try a later time.

It prints what the project held before and after, and the command that undoes it, which the Worker's log has too. If it says that it didn't finish, run the same thing again. Commits pushed since then need their CI run again.

A project with a D1 database of its own is taken back with `pnpm exec wrangler d1 time-travel restore selfie-project-<repository id> --timestamp=<time>`.

To make the token, or a new one if it leaked:

```sh
file="$HOME/.config/selfie-cloud/operator-token"
(umask 077 && openssl rand -hex 32 | tr -d '\n' > "$file") && pnpm --dir ui exec wrangler secret put SELFIE_OPERATOR_TOKEN < "$file"
```

### Nightly copies

At 07:17 UTC, the Worker `selfie-backup` copies the registry and every registered project's database to the private Backblaze bucket `selfie-backups` (`docs/specs/cloud.md` → Nightly copies). The **Nightly copies** workflow fails at 09:43 UTC if they aren't all there. Its log is in **Workers & Pages → selfie-backup → Logs**, by repository ID.

- **To set it up, or give it a new key if one leaked:** the bucket has Object Lock on. From `ui/`, with the Backblaze account's master application key, run `B2_MASTER_KEY_ID=… B2_MASTER_KEY=… node scripts/backblaze.mjs`. It sets how long files are locked and kept, and sets the secrets `B2_KEY_ID` and `B2_KEY` on `selfie-backup`, which nothing else needs. Then delete the old key in Backblaze, and make a new master key, which ends the one you used.
- **To load a copy:** download `projects/<repository id>/<day>.jsonl.gz` in Backblaze's console, and run `node ui/scripts/restore-copy.ts <file> <new.db>`. It makes a SQLite file with every table, and refuses a copy that isn't whole. Loading one back into a project's Durable Object isn't built yet. To go back less than 30 days, rewind it instead.

## Setting up from nothing

Done once, in this order.

### 1. GitHub

1. Rename `diffplug/selfie-hackathon` to `diffplug/selfie`. GitHub then redirects the old name, and the Worker answers it too (`docs/specs/cloud.md` → Projects). Update local checkouts with `git remote set-url origin https://github.com/diffplug/selfie`, and point other repositories' workflows at `diffplug/selfie/.github/actions/selfie@main`.
2. In the GitHub App's settings (**Selfie Snapshot Testing**, `github.com/apps/selfie-snapshot-testing`, App ID `5607634`; "Selfie" alone is reserved by GitHub), then under **Identifying and authorizing users**:
   - set the **Callback URL** to exactly `https://app.selfie.dev/api/auth/callback/github`
   - leave **Request user authorization (OAuth) during installation** off
   - under **Post installation**, set the **Setup URL** to `https://app.selfie.dev/new`, and turn on **Redirect on update**, so whoever installs it lands where they add a repository (`docs/specs/cloud.md` → Adding a project)
   - generate a **client secret**; it and the app's **Client ID** are `GITHUB_CLIENT_SECRET` and `GITHUB_CLIENT_ID`

   Its permissions are `statuses: write`, `contents: read`, and **Pull requests: Read-only** on repositories, **Email addresses: Read-only** on accounts, and no webhook. A permission added later takes effect only once each installation's owner accepts it, under the organization's **Settings → GitHub Apps → Selfie Snapshot Testing**; until then, a project's page lists no pull requests. Without the email permission, GitHub refuses pgstencil's read of `/user/emails`, and every sign-in fails with a 500.
3. Create the `app-production` and `site-production` environments, each limited to `main`, and set the secrets and variables above.

### 2. Neon

1. Create a project `selfie` on PostgreSQL 18, with a database `selfie`, and turn on point-in-time restore. Keep it apart from Dormouse's.
2. Its owner role is the migration role: put its direct URL in `DATABASE_URL`, then apply the schema once: `DATABASE_URL=… pnpm --dir ui db:migrate`, and `db:validate`.
3. Create the runtime role, `selfie_app`, with only the DML sign-in's tables need, and only reading and adding to the registry, the invitations, and the deletions, and renaming a project, by `ui/scripts/runtime-role.mjs` as the owner. It runs SQL over the encrypted connection, since Neon's console would give the role `neon_superuser`. It takes both values from the environment, and running it again sets a new password:

   ```sh
   DATABASE_URL=… SELFIE_APP_PASSWORD="$(openssl rand -hex 24)" node ui/scripts/runtime-role.mjs
   ```

### 3. Cloudflare

1. Add `selfieusercontent.com` as a zone, and point its registrar's nameservers at Cloudflare. Then, under **DNS → Records**, add an `AAAA` record named `*` with the address `100::`, **Proxied**. Nothing is at that address: the record only sends every subdomain to Cloudflare, where the Worker's route answers. Its free Universal SSL certificate covers one level of subdomain.
2. Create the R2 bucket, with its `r2.dev` access left off (`docs/specs/access.md` → Who can do what): `pnpm --dir ui exec wrangler r2 bucket create selfie-blobs --location wnam`.
3. Create the Hyperdrive as `selfie_app`, with caching off, since a sign-out must be seen at once:

   ```sh
   pnpm --dir ui exec wrangler hyperdrive create selfie-auth --caching-disabled --connection-string='postgres://selfie_app:…@<neon host>/selfie?sslmode=require'
   ```

   Use Neon's direct host, not its `-pooler` one, since Hyperdrive pools. Its ID is `HYPERDRIVE_ID`. `ui/wrangler.toml` keeps a placeholder, which `deploy` replaces.
4. Set every Worker secret above on `selfie-app`. Copy `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` from the hackathon's Worker's entries in the password manager. Generate `AUTH_SECRET`, `SELFIE_WRITER_TOKEN`, and `SELFIE_OPERATOR_TOKEN` fresh, with `openssl rand -hex 32`, and give each project its upload token as above.
5. Create the two API tokens above.

### 4. Moving off the hackathon's Worker

The hackathon's Worker, `selfie-hackathon`, holds `hackathon.selfie.dev` as a custom domain, and `selfie-app` claims it.

1. In the dashboard, remove `hackathon.selfie.dev` from `selfie-hackathon`'s domains. The old URL is down until the next step finishes.
2. Run **App production release**. Its smoke checks cover the new origins, the redirect, and starting a sign-in.
3. Sign in at `https://app.selfie.dev/sign-in`, and check a batch's page of a repository you can push to offers Approve.
4. Push a commit, and check its `selfie` status links to `app.selfie.dev`.
5. Delete the `selfie-hackathon` Worker, but not its D1 databases, which are `selfie-app`'s now.
