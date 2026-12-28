---
name: dependency-update
description: Open the PRs that update Selfie's npm dependencies and GitHub Actions pins, either the one weekly routine PR or the fix for an open security alert. Use for "update dependencies", "bump X", a Dependabot alert, or a published advisory in a package we ship, by hand or from tend.
---

# Update dependencies

The policy is Dormouse's (`.github/renovate.json` in diffplug/dormouse), written out here because this repository has no Renovate. Dependabot only raises alerts, so nothing else opens these PRs. Skip a package an open PR already updates, unless that PR is the routine one (**Routine**, step 3). Never merge.

A dependency can reach people four ways, and a PR says which it touches:

- **The npm package**: `dependencies` of `cli/`, `store/`, and `render/`, and `UI_DEPENDENCIES` in `cli/scripts/npm-package.ts`. Users get it with the next npm release, so add a line to `CHANGELOG.md` when a fix there matters to them.
- **The GitHub action**: the same packages, but every repository that uses the action at `@main` gets them, from `pnpm-lock.yaml`, when the PR merges.
- **The app and the site**: what `ui/` and `site/` build or run. The app gets it when a maintainer runs **App production release**, the site on merge if the PR touches `site/`.
- **Nobody**: tests, Storybook, and `demo-video/` and `product-demo/`, which only render our films.

## Security

Run for every open alert, on the first night it is open. Leave an alert alone when an open PR or issue already covers it, unless a fix has since been released:

```sh
gh api --paginate 'repos/diffplug/selfie/dependabot/alerts?state=open&per_page=100' \
  --jq '.[] | [.number, .dependency.manifest_path, .dependency.package.name, .dependency.relationship, .security_advisory.severity, .security_vulnerability.vulnerable_version_range, (.security_vulnerability.first_patched_version.identifier // "no fix")] | @tsv'
```

`pnpm audit` also reports a low advisory for a package named `cli`. That is our own `cli/` directory: ignore it.

1. Find every copy in the vulnerable range (`pnpm why -r <pkg>`), not only the one the alert names. `demo-video/` and `product-demo/` have npm lockfiles of their own.
2. If the consumers' ranges admit the fix, lift the lockfile alone. Otherwise add an override scoped to the consumer under `overrides:` in `pnpm-workspace.yaml`, with the advisory's ID in a comment and when to remove it.
3. Say in the PR how the vulnerable code reaches people, or that it doesn't, and name any copy left behind and why.

Open one PR per run for all alerts, unless one needs a migration. When a fix is under a day old, leave it for the next run. When no fix exists, or it needs a maintainer's decision, file one tracking issue.

## pgstencil

Check nightly. Its releases are ours and approved with 2FA, so it has no cooldown. Open a PR for `pgstencil` and `@pgstencil/auth`, on one version, the first night a newer one is out. Say whether the release adds a migration, which the app's release applies to production.

## Routine

Minimum age of a routine release: a patch 1 day, a minor 3 days, a major 14 days.

1. List candidates with `pnpm outdated -r`, and compare the action pins in `.github/` and `.config/tend.yaml` with their latest releases. Delete an override that no longer matches anything.
2. Read the release notes between the two versions for every direct dependency. Projects publish fixes there that raise no alert. When a release fixes a vulnerability in something we ship, put it in its own PR, opened first, and name the advisory.
3. Open one PR for the rest of the run, except `playwright-core`. Name its branch `deps/routine-<date>`, and no other PR's: that prefix is how the next run knows it. If one is still open, rebuild its branch from `main` and force-push it instead of opening another, keeping a maintainer's changes: a group they dropped stays out.
4. Give each of these with an update its own commit, so each can be reviewed and dropped alone, and put every other patch and minor in one more:
   - React: `react`, `react-dom`, `react-is`, and their `@types`.
   - `hono` and `@hono/node-server`.
   - Vite and Vitest, with `@vitejs/plugin-react` and `@cloudflare/vitest-plugin`.
   - Storybook: `storybook` and `@storybook/*`.
   - `sharp`, which decodes every image. A change in what it decodes changes image hashes (`docs/specs/store.md`), so never edit a hash in `store/test/png.test.ts` to pass.
   - GitHub Actions, majors included, pinned to a commit with its version in a comment. Never edit `tend-*.yaml`: change its pins in `.config/tend.yaml` and regenerate with `uvx tend@<version> init`, using the version in their header.
5. Open a separate PR for `playwright-core`, with the container image of the same version in `render/src/environment.ts` and everything that names either. It changes the environment ID (`docs/specs/render.md`), so every project's stories render again and may look different: open the PR with that sentence.
6. When an update fails CI, drop its package or group from the PR, and give the failure in the PR body. Drop one by regenerating the lockfile without it, never by reverting its commit alone: groups share lockfile entries.
7. Keep `@types/node` on the major that `engines.node` and the workflows run.
8. List pending majors in the run's summary, each with what it would take, and open none. Include pnpm, which is pinned in `package.json`, `.github/workflows/selfie.yml`, and `.github/actions/selfie/action.yml`.

Leave `hyperframes` alone unless an alert needs it.

## Making the change

- **Lockfile only, where a range already admits the release**: `pnpm update -r --lockfile-only --no-save --depth Infinity <pkgs>`, then `pnpm install`. Edit exact pins in `package.json`, and `catalog:` in `pnpm-workspace.yaml`, first. Keep an exact pin exact, and one version of a package across workspaces. Never edit `pnpm-lock.yaml` by hand.
- **Release age**: pnpm enforces only the one-day floor, and npm in the two film directories enforces none, so check dates with `npm view <pkg> time --json`. Never pass a flag that skips the cooldown, or add to `minimumReleaseAgeExclude`.
- Read the lockfile diff before committing: every changed package must be one you meant to move, or a dependency of one.
- **Merging `main` into a dependency PR**: resolve `package.json` and `pnpm-workspace.yaml` by hand, take `main`'s `pnpm-lock.yaml`, then run the PR's update again, as above, for every package its body lists that `main` still has below the listed version, pinned to the listed version (`<pkg>@<version>`) so the rerun can't move past it. pnpm refuses a version for a package that is only transitive: leave the version off, and put the version it lands on in the PR body. Re-resolving `main`'s lockfile alone leaves a lockfile-only bump at the old version wherever the range still admits it, and CI stays green. Before pushing, check that every listed package is at its listed version or newer, and that the lockfile diff against `main` moves nothing backwards.
- Run `pnpm test`, and `pnpm build:ui && pnpm npm-package 0.0.0-ci <dir>` when the npm package's dependencies moved.
- **Selfie's own status**: if stories changed, say so in the PR and which package did it. Approving them is a maintainer's.

The PR body lists each package with its old and new version, and anything in the release notes that affects how we use it.
