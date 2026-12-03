# Changelog

Every release of [`@diffplug/selfie`](https://www.npmjs.com/package/@diffplug/selfie) on npm, newest first, each tagged `vX.Y.Z` (`OPERATIONS.md` → Releasing).

The format is based on [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

### Added

- `selfie diff <batch> <story>` paints what changed in one story, highlighted on its current image, writes it as a PNG beside the images `selfie review` exports, and prints its path and pixel diff. `--baseline` compares as `selfie review --baseline` does ([#118](https://github.com/diffplug/selfie/pull/118)).

### Changed

- **Breaking:** `selfie` needs Node 24.7.0 or later, not 24.0.0. Before 24.5.0, Node has no post-quantum key exchange, and 24.5.0 and 24.6.0 can't open a store.
- `selfie push` and `selfie pull` reach an https remote only under the post-quantum key exchange `X25519MLKEM768`, so a token never goes under X25519 alone. On a Node that can't do it they fail with `node-not-post-quantum`, and against a server or a proxy that won't, with `remote-not-post-quantum`.
- **Breaking for agents:** `selfie review` no longer paints a diff image for every changed story. Its document is `schemaVersion: 2`, and `differences[].diff` is gone. `current`, `golden`, `pixelDiff`, and `hunkGroups` are as they were. An agent that opened `diff` should run `selfie diff <batch> <story>` and open the `diff` path it prints, and `next` says so whenever anything changed.
- `selfie review` doesn't run the differ for a pair whose result it already keeps, so reviewing a batch again is faster: about half a second less for 80 changed stories.
- `selfie push` sends each changed pair's record, and no longer a diff image and pixel diff, which nothing read. `diffs` in its JSON counts the records it sent. Once `app.selfie.dev` no longer takes them, a `selfie push` from 0.1.0 fails at its last step, after everything else has gone, so upgrade ([#120](https://github.com/diffplug/selfie/pull/120)).

### Removed

- `selfie review` writes no `review.json` beside a batch's exported images, and the library no longer exports `readReviewCache` or `ReviewCache`. Its JSON already has each difference's paths and pixel diff, and the store has every fact about a batch ([#120](https://github.com/diffplug/selfie/pull/120)).

## [0.1.0] - 2026-11-28

### Added

- The first release on npm, as `@diffplug/selfie`, with one command, `selfie`, which runs on Node 24 or later ([#100](https://github.com/diffplug/selfie/pull/100)).
- `selfie render` and `selfie review` render a built Storybook in a container pinned by digest, and say what changed against what its Git history approved, as one JSON document whose exit code says whether anything blocks.
- `selfie approve` and `selfie reject` decide on a batch, and `selfie ui` serves a page to look and decide on.
- Notes: a person points at an image in `selfie ui`, and a coding agent gets them with `selfie agent-await-feedback`, and answers with `selfie reply`.
- `selfie push` and `selfie pull` share batches and decisions with `app.selfie.dev`, which gives each commit a `selfie` status on GitHub.
- `selfie flakes` finds stories that don't render the same way every time, and `selfie skill` prints guides for a coding agent: `quickstart` and `fix-flakes`.
