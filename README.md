# Selfie - distributed Storybook testing

[![maintained with tend](https://img.shields.io/badge/maintained_with-tend-bba580?logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PGcgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoMCwxNikgc2NhbGUoMC4wMTI1LC0wLjAxMjUpIiBmaWxsPSIjZmZmIiBzdHJva2U9Im5vbmUiPjxwYXRoIGQ9Ik02ODAgMTEyOCBjNjIgLTk2IDY5IC0xNzggMjAgLTI0MSAtMTcgLTIyIC0yMCAtNDAgLTIwIC0xMzQgbDEgLTEwOCAyMSAyOCBjMTEgMTYgMzAgNDcgNDIgNzAgMTIgMjIgMzIgNDkgNDYgNTkgMzcgMjcgMTE0IDM4IDE4NCAyNyA5MyAtMTUgOTQgLTE4IDQ0IC03OSAtNzIgLTg4IC0xMDkgLTExMyAtMTc2IC0xMTcgLTMxIC0yIC02NCAxIC03MiA2IC0yMyAxNSAyMSA1NiAxMDcgOTggNDAgMjAgNzEgMzggNjkgNDAgLTYgNyAtODggLTE3IC0xMjYgLTM3IC00OSAtMjUgLTEwMCAtNzggLTEyMSAtMTI1IC0xNSAtMzMgLTE5IC02NiAtMTkgLTE4OCAwIC0xNTcgOCAtMTk1IDUwIC0yMzIgMTcgLTE2IDM2IC0yMCA4NSAtMTkgNjIgMSA2MyAxIDczIC0zMiA5IC0zMiA5IC0zMyAtMjIgLTQwIC01MCAtMTIgLTEzMiAtNyAtMTY0IDEwIC00MCAyMSAtNzkgNjkgLTkyIDExNCAtNSAyMCAtMTAgMTAyIC0xMCAxODIgMCA4MCAtNSAxNjIgLTExIDE4NCAtMjIgNzkgLTEzNSAxNjYgLTIzNCAxODEgLTM3IDYgLTM1IDMgMzAgLTI4IDc4IC0zOSAxNDQgLTkxIDEzMiAtMTA0IC01IC00IC0zNyAtOCAtNzEgLTggLTc3IDAgLTExNyAyNCAtMTgyIDEwOSAtNTIgNjggLTUxIDcwIDQyIDg1IDcxIDExIDE0MyAwIDE4MyAtMjkgMTYgLTExIDQwIC00MyA1NCAtNzMgMTMgLTI5IDMyIC01OSA0MSAtNjYgMTQgLTEyIDE2IC03IDE2IDU4IDAgNTkgNCA3NyAyMyAxMDIgMTkgMjYgMjMgNDYgMjUgMTMwIDMgNjcgMCA5OSAtNyA5OSAtNyAwIC0xMSAtMjMgLTEyIC01NyAwIC0zMiAtNiAtNzYgLTEyIC05NyBsLTEyIC00MCAtMjcgMzIgYy0zNCA0MSAtNDMgOTYgLTI0IDE1MSAxNCA0MSA3NSAxNDEgODYgMTQxIDMgMCAyMSAtMjQgNDAgLTUyeiIvPjwvZz48L3N2Zz4K)](https://github.com/max-sixty/tend)

Visual screenshot testing is an excellent control surface for directing coding agents. Using renders inside the coding loop can increase render counts by 100x to 1000x, which is wildly unaffordable with existing centralized render services such as Chromatic.

Selfie is a visual review gate built for that loop. It runs on your machine beside your agent, in CI, and on GitHub, and it's piloting with StorybookJS. PRs to support other testing models are welcome.

Go to [selfie.dev](https://selfie.dev) to follow development after the hackathon.

## Watch it

| [Why Selfie](https://youtu.be/8B3-v4DTwfU) | [Product demo](https://youtu.be/FiGuwfB13b0) |
| --- | --- |
| <a href="https://youtu.be/8B3-v4DTwfU"><img src="https://img.youtube.com/vi/8B3-v4DTwfU/maxresdefault.jpg" alt="Watch: Why Selfie" width="380" /></a> | <a href="https://youtu.be/FiGuwfB13b0"><img src="https://img.youtube.com/vi/FiGuwfB13b0/maxresdefault.jpg" alt="Watch: Selfie product demo" width="380" /></a> |
| From Storybook to Chromatic to Selfie: why snapshot testing has to change for coding agents. | The real app: a two-line CSS change touches all 124 stories, and a person and an agent work through it together. |

You can also look around the hosted review pages without signing in: here's [Selfie reviewing itself](https://app.selfie.dev/diffplug/selfie).

## What it does

- **Fits an agent's loop.** `selfie review` prints one JSON document naming each changed story's images and saying where they differ, with an exit code that says whether anything blocks. `selfie diff` paints any one of them as a highlight.
- **Runs where the agent runs.** On an M4 MacBook Air, Selfie's own Storybook of about 140 stories renders in under 30 seconds, with no cloud and no bill per image. A larger Storybook of 541 stories takes about 70 seconds. Reviewing a build that's already rendered takes under half a second.
- **Says what kind of change it is.** Selfie separates what moved or gained spacing from what really changed, and finds one change repeated across stories, so you can accept it once.
- **Lets you point at the problem.** Write a note on an image, and your agent gets your words, the exact box, and a picture of what you saw. It answers on the same note, and you flip between before and after.
- **Follows Git.** An approval counts wherever history reaches it, so it isn't repeated after a commit, a rebase, or a merge.
- **Keeps the pixels reproducible.** Stories render in a container pinned by digest, and `selfie flakes` finds any that still vary between renders.
- **Reports on every commit.** A GitHub Action renders each push, and the commit gets a `selfie` status that links to its review.

## Quickstart

Paste this into your coding agent, in your project:

```text
Set up Selfie in this repository. Run this, and follow what it prints:

npx selfie.dev skill quickstart

If npx stops with EBADDEVENGINES, use npx --force selfie.dev in every command.
```

It works out how your Storybook builds, writes `selfie.config.json`, proves that a story really renders, warns you about anything in your way, such as uncommitted changes, and offers to set up commit statuses on GitHub. It won't commit anything without asking. You'll get a URL to open, and what to do next.

You'll need Node 24.7.0 or later, and Docker. Selfie is published on npm as [`selfie.dev`](https://www.npmjs.com/package/selfie.dev). Run it as `npx selfie.dev`, which uses a project's own copy if it has one. Its command is `selfie`, but `npx selfie` runs an unrelated package.

If `npx` stops with `EBADDEVENGINES`, run `npx --force selfie.dev` instead, in every Selfie command, including those Selfie prints. An [npm bug](https://github.com/npm/cli/pull/10302) makes `npx` refuse a project whose `devEngines` names another package manager, or a Node you aren't running. Leave `devEngines` as it is.

## How it works

**An agent's loop** starts with `npx selfie.dev review --build --compact` in a trusted checkout. Repeated pixel changes share an example. A story with another change stays in full. Inspect every pair with `npx selfie.dev review <batch>` and highlight a story with `npx selfie.dev diff <batch> <story>`. To approve what you saw, use `npx selfie.dev approve <batch> --review <reviewHash> --all` with the hash from that review. If the comparison has changed, Selfie asks you to look again. You can replace `--all` with `--story <pattern>` to approve a subset. That approval changes the review hash, so run `npx selfie.dev review <batch>` again before approving the next subset.

**A person's loop** is the same, with `npx selfie.dev ui` for the looking and deciding.

**To work together,** a person rejects any story in `selfie ui` with notes on what's wrong, and copies them into any agent. The copied commands give the agent the exact image you saw and a crop of any box you drew, even on an unchanged story. After making the change, the agent runs `npx selfie.dev render --build` in a trusted checkout. The person flips against the image they wrote on, and a note goes from the shelf once a new image replaces the one it's on.

**In the cloud,** a GitHub Action renders every pushed branch and uploads its batch. Each commit gets a `selfie` status: red if a story failed, yellow if a change isn't approved yet, and green if everything matches what's approved.

**In your running Storybook,** you can write the same notes with nothing rendered. Run `npm install --save-dev selfie.dev`, add `addons: ["selfie.dev"]` to `.storybook/main.ts`, and press Alt+Shift+R (Option+Shift+R on a Mac) on any story, or click **Note for agent**: hover it or type in it first, drag a box around what's wrong, and copy the notes into your agent.

A project needs a `selfie.config.json` at its Git top level, which says where its built Storybook is and how to build it, and may also set its environment, init script, and how close changed hunks join.

### In Dormouse

[Dormouse](https://dormouse.sh) can show the review page in the terminal pane that runs it. In a project that uses Selfie, add this to `dormouse.yml` beside `selfie.config.json`, then run `dor tool selfie`:

```yaml
tools:
  # Selfie's review board for this project's stories. Agents: `npx selfie.dev review --compact` prints the same facts as JSON.
  selfie:
    run: [npx, --yes, "selfie.dev", $ARGS]
    prespawn_dedupe: [selfie, $HERE]
```

To hold a project to one version, write it as `selfie.dev@X.Y.Z`. In this repository, `dor tool selfie` runs Selfie from source instead, and the page updates as you edit `ui/src/client/`.

### Commands

`npx selfie.dev <command>` runs these, or `pnpm selfie <command>` from a checkout.

| Command | Does |
| - | - |
| `render` | Renders a built Storybook and records a batch. For both `render` and `review`, use `--build` in a trusted checkout to build first. If Selfie reports a stale build, rebuild or pass `--no-build` only if you can confirm the existing output is current |
| `review` | Shows a batch's diff against what its history has approved, as one JSON document whose exit code says whether anything blocks. With no batch, it uses the one for this exact built Storybook, and records one only if there's none yet. `--baseline` compares with what a commit's history approved, or with another batch |
| `image <hash>` | Exports a note's original image and, with `--box x,y,width,height`, its selected pixels. Add `--remote <url>` to fetch a missing image from the project |
| `diff` | Paints what changed in one story of a batch, highlighted on its current image, and prints the PNG's path |
| `approve`, `unapprove` | Approves what a batch changed, added, or removed, or undoes that, on any branch, on a dirty tree if you like |
| `ui` | Serves a local review page, to look at a batch's images, approve them, or reject them, saying what's wrong for your agent. It renders only when you ask it to on the page |
| `selfie`, with no command | Opens every story of a built Storybook, running, to write notes on, which renders what they're on |
| `push`, `pull` | Sends a batch and its decisions to the cloud, and takes what a commit's history approved, and the default branch's batch it started from, from it |
| `flakes` | Renders a built Storybook several times, and says what wasn't the same each time. `npx selfie.dev skill fix-flakes` is a guide for a coding agent to fix what it finds |
| `skill` | Prints a guide for a coding agent: `quickstart` to set Selfie up in a repository, and `fix-flakes` to make every story render the same way |

## What's built, and what isn't

The local loop, CI, and commit statuses are all built and in use on this repository.

The cloud service at [app.selfie.dev](https://app.selfie.dev) is deployed for a few repositories. Anyone can view the public ones, and for now only one person can sign in, through GitHub, to view a private one, approve, or upload.

Not built yet:

- **Change grouping,** so that changed stories are grouped by the code change that caused them, and changes nobody asked for are flagged
- **Trusting local results,** so that the cloud can accept an agent's renders without rendering them again
- **Signing in for everyone,** with access that follows GitHub's permissions, private repositories included
- **Notes in the cloud.** Notes are local for now

## Built for the Meta Global AI Developer Hackathon

We previously launched [Selfie](https://lib.selfie.dev), a snapshot testing library focused on data rather than screenshots with no cloud or agent integrations. We are backgrounding it to focus on this completely new and unrelated service, which shares the same general theme and name but none of its code. Everything in this repo was built from November 1, 2026 onward for the [Meta Global AI Developer Hackathon](https://cerebralvalley.ai/e/meta-ai-developer-hackathon/details), aside from the mascot cutout reused on the end cards of `demo-video/` and `product-demo/`.

## Architecture

Selfie stores data in two places:

- **Locally,** at `~/.config/selfie/<git-origin-slugified>/`, in SQLite and image files. Locally generated renders live here, along with what's mirrored from the cloud.
- **In the cloud,** in a Hono app on Cloudflare Workers at `app.selfie.dev`, with render metadata in a per-project D1 database and image bytes in R2. Signing in goes through GitHub, with [pgstencil](https://github.com/diffplug/pgstencil) keeping its sessions in Postgres. Built Storybooks are served from `selfieusercontent.com`, a site of their own, each on its own subdomain.

The landing page at `selfie.dev` is plain HTML in [`site/`](site/), on Cloudflare Pages. [OPERATIONS.md](OPERATIONS.md) says how each is deployed.

Implementation details:

- image renders are fully opaque 8-bit RGB, and transparency is not supported
- image renders are always referred to by the SHA256 hash of the render pixel data in the PAM format
  - the db primary key of images is based on this SHA256, truncated to the safe range for positive javascript integers
  - images whose truncated hash collides are stored in the same table under monotonic negative integers
- stories render with Playwright, in a container pinned by digest
- the local app is built with SQLite, TypeScript and Vite
- the review UI is a Hono app with GitHub Primer, on loopback only when it's local
- commit statuses come from a GitHub App

The full reference is in [`docs/specs/`](docs/specs/). Start with the [glossary](docs/specs/glossary.md).

## Third-party open source

- [Storybook](https://storybook.js.org) (MIT)
- [Playwright](https://playwright.dev) (Apache-2.0)
- [Hono](https://hono.dev) (MIT)
- [Vite](https://vite.dev) (MIT)
- [GitHub Primer](https://primer.style) (MIT)
- [React](https://react.dev) (MIT)
- [sharp](https://sharp.pixelplumbing.com) (Apache-2.0)
- [SQLite](https://sqlite.org) (public domain)

The two videos are built in [`demo-video/`](demo-video/) and [`product-demo/`](product-demo/) with [HyperFrames](https://hyperframes.heygen.com) (Apache-2.0), [GSAP](https://gsap.com) ([standard license](https://gsap.com/standard-license)), and the Bagel Fat One and Jost fonts (OFL-1.1), with voiceover from [ElevenLabs](https://elevenlabs.io).

## License

[FSL-1.1-MIT](LICENSE) — Copyright 2026 DiffPlug LLC
