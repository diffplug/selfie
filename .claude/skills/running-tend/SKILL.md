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
