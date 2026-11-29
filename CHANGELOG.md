# Changelog

Every release of [`@diffplug/selfie`](https://www.npmjs.com/package/@diffplug/selfie) on npm, newest first, each tagged `vX.Y.Z` (`OPERATIONS.md` → Releasing).

The format is based on [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

## [0.1.0] - 2026-11-28

### Added

- The first release on npm, as `@diffplug/selfie`, with one command, `selfie`, which runs on Node 24 or later ([#100](https://github.com/diffplug/selfie/pull/100)).
- `selfie render` and `selfie review` render a built Storybook in a container pinned by digest, and say what changed against what its Git history approved, as one JSON document whose exit code says whether anything blocks.
- `selfie approve` and `selfie reject` decide on a batch, and `selfie ui` serves a page to look and decide on.
- Notes: a person points at an image in `selfie ui`, and a coding agent gets them with `selfie agent-await-feedback`, and answers with `selfie reply`.
- `selfie push` and `selfie pull` share batches and decisions with `app.selfie.dev`, which gives each commit a `selfie` status on GitHub.
- `selfie flakes` finds stories that don't render the same way every time, and `selfie skill` prints guides for a coding agent: `quickstart` and `fix-flakes`.
