---
name: running-tend
description: Project-specific instructions for tend workflows running on this repo.
---

## CI checks

Pass `--skip 'selfie'` everywhere `/tend-ci-runner:monitor-ci` and the review's approval check take `--skip`. That name is the commit status Selfie posts, not CI: it stays `pending` until a person approves the changed images in app.selfie.dev, which no review waits for.

Nothing is lost by skipping it. A story that fails to render also fails the `storybook` job in the Selfie workflow, which the poll still reads. Don't skip `storybook`.
