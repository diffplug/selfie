---
name: running-tend
description: Project-specific instructions for tend workflows running on this repo.
---

## CI checks

Pass `--skip 'selfie'` everywhere `/tend-ci-runner:monitor-ci` and the review's approval check take `--skip`. That name is the commit status Selfie posts, not CI: it stays `pending` until a person approves the changed images in app.selfie.dev, which no review waits for.

Nothing is lost by skipping it. A story that fails to render also fails the `storybook` job in the Selfie workflow, which the poll still reads. Don't skip `storybook`.

## Dependency updates

Both follow `.claude/skills/dependency-update/SKILL.md`; load it.

- **`tend-nightly` Step 5: run its Security section for every open Dependabot alert, on the first night it is open.** This replaces the upstream step's "open for more than a few days". Then run its pgstencil section.
- **`tend-weekly` Step 5: run its Routine section.** Leave every PR for a maintainer to merge.
- **Merging `main` into a dependency PR** (`resolve-conflicts`, or any session updating its branch): follow its **Merging `main` into a dependency PR**.

## Security findings

Every tend session log here is uploaded as a public artifact, an audit's findings stay private until they're fixed (`docs/specs/security-audit.md` → Embargo), and `selfie-bot` must never hold one (`OPERATIONS.md`, the `diffplug/selfie-embargo` setup). When any work, a subagent's included, comes across something in our own code or configuration that might let someone read a project's private data or act without authority:

- **Stop at the suspicion.** Don't investigate it, reproduce it, or describe it anywhere: not in a post, a commit, the step summary, your own text, or a subagent's report. A subagent you brief gets this same rule.
- **Say only that it exists.** In the summary, give how many, the audit domain (`reads` or `custody`) each falls under, and that a maintainer should run the security audit (`docs/specs/security-audit.md` → Running it by hand) on the tree it turned up in: `main`, or the branch or PR under review. For a PR from someone who can't push here, say to read all of it first, since the audit runs its code on their machine. Name no file, route, or mechanism.

A published advisory in a dependency, such as a Dependabot alert, is already public: handle it by **Dependency updates** above.
