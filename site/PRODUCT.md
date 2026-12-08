# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Two primary audiences, weighted equally:

- **Developers steering coding agents on a StorybookJS project**, who want visual review inside the agent's loop.
- **Frontend teams paying for a hosted visual testing service such as Chromatic**, who are looking for a cheaper or local replacement.

The page pitches to developers who already know what snapshot testing and Chromatic are, and doesn't stop to explain them. Anyone who doesn't gets one way in: the hero's "Wait, what is snapshot testing?" link to the Why Selfie video.

Secondary audience: existing users of the Selfie snapshot testing library (Java, Kotlin, Python). They need one thing from selfie.dev, which is to get to lib.selfie.dev: the home page's footer and the 404 page point them there, and the old library paths redirect.

## Product Purpose

Selfie is distributed Storybook testing: a visual review gate that runs on your machine beside your agent, in CI, and on GitHub. It exists because putting renders inside the coding loop can multiply render counts by 100x to 1000x, which is wildly unaffordable with centralized render services.

selfie.dev is the product's home. It introduces Selfie, sends people to the repository and quickstart, and honors the permanent redirects for the older library.

**Near-term milestone:** the local-only install is usable now, and the GitHub App is in a beta that people ask to join by email.

## Positioning

Renders happen where the agent runs, with no cloud required and no bill per image, and `selfie review` gives the agent one JSON document and an exit code. That is what makes visual review affordable at agent scale.

## Operating Context

- An agent runs `selfie review`, looks at the images it names, with `selfie diff <batch> <story>` for a picture of what changed, runs `selfie approve <batch> --all`, commits, and reviews again.
- A person uses `selfie ui` for the same loop, and can leave notes on an image for the agent to act on and answer.
- In CI, a GitHub Action renders each push, and the commit gets a `selfie` status linking to its review.
- Setup starts by pasting the quickstart prompt into a coding agent, which runs Selfie from npm as `@diffplug/selfie`. It needs Node 24.7.0 or later, and Docker.

## Capabilities and Constraints

**Built:** the local loop, CI, and commit statuses, in use on Selfie's own repository. Change classification (moved or gained spacing versus really changed), notes on images, Git-following approvals, reproducible renders in a digest-pinned container, and `selfie flakes`.

**Not built:** signing in for anyone but the owner, private repositories, notes in the cloud, and trusting local results without re-rendering. Don't imply any of these exist.

**The app:** the review UI uses GitHub Primer and looks exactly like GitHub, with no distinctive style of its own.

**Hosting:** Cloudflare Pages project `selfie-landing`, serving static files from `public/`. The app is on its own origin, `app.selfie.dev`, and `lib.selfie.dev` stays on a separate project.

**Reserved paths:** `/jvm`, `/py`, `/demo-gif`, `/go`, `/other-platforms`, and `/js` are permanent redirects, because released jars and wheels link to them. They can't be reused for anything on this site.

**Terminology:** the library and this product share a name and a general theme but no code. Keep them clearly separate.

**Beta ask:** the home page closes on the quickstart prompt beside the beta ask: Selfie works locally now, and to use the GitHub App ([example](https://app.selfie.dev/diffplug/dormouse)) people email support@selfie.dev to join the beta. The hero's shutter, "Join the beta", leads to it. Someone who signs in to app.selfie.dev before it's open to them lands on `/#join=<email>`, which says the GitHub App is in beta and points at the email. The MailerLite list from before (form "selfie.dev signup", group "selfie.dev launch") is no longer offered, and `welcome.html` stays for anyone confirming an old signup.

## Brand Commitments

- The name is Selfie, from DiffPlug LLC.
- The "robots taking selfies" theme stays, and the premise can be playful. The art itself should be serious: the owner rejected the cute anime style. The current hero robot isn't binding; the only art reused from the earlier library is the mascot cutout on the video end cards.
- Background: [Surrendering to grooves in latent space](https://nedshed.dev/p/surrendering-to-grooves-in-latent-space) tells how the name and theme came about. Phones beat DSLRs because they have fewer, simpler controls, and that idea shaped the earlier library's design.
- Jost is the typeface. Bagel Fat One and Andika were tried and rejected.
- The library notice stays verbatim, as specified in diffplug/selfie#26.

The rest of the branding is unsettled. The owner intends to work it out next, and the beta's emails will follow it.

## Evidence on Hand

- **Render timing on an M4 MacBook Air, per the root README:** about 140 stories in under 30 seconds, and 541 stories in about 70 seconds. Reviewing an already-rendered build takes under half a second.
- **Scale example:** one style tweak changed 290 of a Storybook's 541 stories.
- **Video:** [Why Selfie](https://youtu.be/8B3-v4DTwfU), linked from the hero as the explainer for newcomers. The product demo video was dropped from the site.
- **Live proof:** [Selfie reviewing itself](https://app.selfie.dev/diffplug/selfie), viewable without signing in.
- **Assets:** `public/icon.svg`, `public/logo.svg`, `public/apple-touch-icon.png`, `public/img/plates/`, `public/img/og.png`.
- **Absent:** customers, testimonials, press, and pricing. Don't fabricate them.

## Product Principles

1. Be exact about what's built. It's a pilot, and saying so plainly is part of being believable.
2. Serve both primary audiences without making either feel like an afterthought.
3. Never strand a library user. Released artifacts link here, and those links must keep working.
4. Lead with what a local, agent-sized workflow makes possible, backed by real measurements.
