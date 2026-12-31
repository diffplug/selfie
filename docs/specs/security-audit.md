# Security audit

> - Read `docs/specs/security.md` first.
> - Owns how the security specs are audited: when, by whom, what counts as passing, and where a finding goes. It's Dormouse's audit (`docs/specs/security-audit.md` in `diffplug/dormouse`), cut down to one promise, that private data stays private (rationale).
> - Defers each agent's procedure to its prompt in `.github/audit/`.

## When

`.github/workflows/security-audit.yaml` audits weekly, by hand, and **on every release of `app.selfie.dev`, which deploys nothing unless every domain passes**. `app-production.yml`'s `deploy` needs it.

- **FAIL IF** `P24` `app-production.yml` can deploy without a passing audit of the commit it deploys: its `audit` job is gone, skippable, or allowed to fail, or `deploy` doesn't need it. Pinned by `scripts/security-audit.test.mjs`.

## Domains

Each domain is an agent of its own, on Opus, in a job of its own, given `.github/audit/_preamble.md` and its own file there, whose `**Scope` names the specs it owns.

| Domain | Owns |
|---|---|
| `reads` | `docs/specs/security-reads.md` |
| `custody` | `docs/specs/security-custody.md`, `docs/specs/security-audit.md` |

- **Must put every `FAIL IF` rule in a `docs/specs/security*.md` spec that exactly one domain owns, with an ID, `P<n>`, that no other rule has and that's never reused.** Pinned by `scripts/security-audit.test.mjs`.
- **Each agent also reads for what the rules miss**, and says when it has.

## Verdicts

**A verdict is worked out from the agent's lines by `scripts/security-audit.mjs`, never taken from what it concludes.** The preamble fixes the lines' form.

| Verdict | When | The job |
|---|---|---|
| `FAIL` | Any rule failed, or any `BLOCKER` was found | Fails |
| `INCONCLUSIVE` | Otherwise, a rule has no result or skips a clause, a check couldn't be made, a line is malformed, a `BLOCKER` or `WARNING` gives no evidence, or the report was never finished or never read past the rules | Fails |
| `PASS` | None of these | Passes |

- **FAIL IF** `P25` a report that's missing, empty, cut off, or lacks a result for any of its rules can compute `PASS`; or an agent's own statement of its verdict counts for anything. Pinned by `scripts/security-audit.test.mjs`.

## Embargo

**What an audit finds is private until it's fixed**, since this repository, its logs, and its artifacts are public.

| Where | What it carries |
|---|---|
| The run's public step summary | Each domain's verdict, and how many rules passed, failed, and weren't determined, and how many findings there were |
| An issue in the private repository `diffplug/selfie-embargo`, one open per domain | Everything that didn't pass, and every finding, commented on by each later run that isn't clean. Only a person closes it |

- **FAIL IF** `P26` `.github/workflows/security-audit.yaml` can publish what an audit found: it uploads an artifact, holds any write permission, turns on the action's `show_full_output` or `display_report`, runs with debug logging, which prints the same, however it was turned on and up to the step before the agent, runs an npm dependency's code before the agent starts, or writes anything but what `publicSummary` in `scripts/security-audit.mjs` gives to a log or summary. Pinned by `scripts/security-audit.test.mjs`.
- **FAIL IF** `P27` the audit's agent is given a credential that reads private data or writes anywhere: any secret but Claude's own token, `EMBARGO_TOKEN` in any step but the one that files, or a checkout that keeps its credentials. Pinned by `scripts/security-audit.test.mjs`.
- **FAIL IF** `P28` `tend` watches a workflow that runs the audit, `app-production.yml` included, in `.config/tend.yaml` or `.github/workflows/tend-ci-failures.yaml`, since its bot answers a failed run in public. Pinned by `scripts/security-audit.test.mjs`.
- **FAIL IF** `P29` `diffplug/selfie-embargo` can be seen by the public: `curl -s -o /dev/null -w '%{http_code}' https://github.com/diffplug/selfie-embargo` must print 404.

A run whose finding couldn't be filed fails, and says only that.

## Canaries

**`node scripts/security-audit.mjs canary <domain>` measures whether the audit would catch a leak**, by planting some from `.github/audit/canaries/` in a copy of the tree, without its tests, and counting those the domain's agent reports. It runs on a person's machine, and files nothing.

- **Each canary must be a real leak**, naming the rule it breaks and the file it's in. **Must still apply to the tree.** Pinned by `scripts/security-audit.test.mjs`.

## Running it by hand

`node scripts/security-audit.mjs run <domain>` audits the working tree with the Claude Code CLI, and leaves `audit-<domain>.md`, which Git ignores. It files nothing, and is never what a release waits on.

- **Never run it, or `canary`, on a tree with a commit from someone who can't push here, until someone who can has read all of it.** Both run that tree's own code, and an agent that reads it and may run any command, as whoever started them, with every login and file they have.

## Future

- A findings ledger, and publishing each finding once it's fixed or 7 days old, as Dormouse does. It's what makes sense once someone other than us relies on the promise.
- A second opinion from another vendor's model, and a monthly red team.
- A canary run in CI, with its recall published.
- Filing from a job no agent ran in.
