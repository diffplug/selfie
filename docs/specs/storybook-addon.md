# Storybook addon

> Notes for a coding agent, written on a story in a running Storybook, before anything's rendered.
>
> - Owns the addon: how Storybook loads it, its server, and the notes written there. `docs/specs/feedback.md` owns what a live note captures and asks, and the shelf, which this reuses.

Source of truth: `cli/src/storybook/preset.ts` and `cli/src/storybook/server.ts`, `ui/src/client/addon/`, and `ui/src/shared/addon.ts`; tests in `cli/test/storybook-addon.test.ts` and `ui/test/storybook-addon.test.ts`.

## In Storybook

- **Must load with one line, `addons: ["selfie.dev"]`**, which Storybook finds as the package's `./preset` (`docs/specs/cli.md` → Package).
- **Must use only what Storybook's config takes, `managerHead` and `previewHead`, its preview frame, and its URL, and never import its API**, so one addon works in every version from 8 on (rationale).
- **Must add nothing to a built Storybook**, since that's what Selfie renders (`docs/specs/render.md`).
- **Must leave Storybook running where the addon can't, and say why once in its terminal**, as with a Node too old for the store or a folder that isn't in a Git repository.
- **Must draw in a shadow root of its own**, so neither its styles nor Storybook's reach the other, and keep keys typed there from Storybook's shortcuts.

## Notes in Storybook

- **Must begin a note with `r`, in Storybook's page or in the story, or with Note for agent.** Never on a key typed into something, or one the story takes for itself. A story that's in a frame of its own inside its page keeps its keys, so there it's the button.
- **Must capture the story's frame, and ask its page, as a live note does** (`docs/specs/feedback.md` → Live notes), and hold the story still on that capture at the shape it was captured.
- **Must say to look for the browser's question once a capture takes over a second, and offer to write the note without one**, since a browser may never ask, or its question go unseen.
- **Must take the story from the preview frame's URL, or from Storybook's own when a story has changed the frame's**, as one with a router does.
- **Must keep what Controls and the toolbar changed with the note**, as Storybook writes them in its URL.
- **Never call a note a rejection**, since there's no image for it to be on.
- **Must keep notes in the browser, by project and folder** (rationale). They're not the notes `selfie ui` keeps.
- **Must keep every note until someone deletes it, and offer to delete all once exactly those have been copied**, since no batch says when one's been acted on.
- **Must say in the text for an agent that each note is on the working tree as it was then**, name the story's file as its page did, and give the capture as an `npx selfie.dev image` command.

## Its server

Storybook's own server takes routes from an addon only from version 9 on, so the addon has one, for as long as Storybook runs.

- **Must listen only on loopback, on a port of its own, and check the `Host` header**, as the review server does (`docs/specs/access.md` → Local review server). A Storybook opened from another machine shows no addon, since that machine has no such server.
- **Must serve only the addon's script and stylesheet, and take only a PNG of at most 16 MiB at `POST /captures`**, which it keeps in the project's store.
- **Must take a capture only from a loopback origin, with the token it put in Storybook's page**, a new one each run.

## Future

- Tests that run the packed addon in Storybook 8, 9, and 10 in CI.
- One shelf with `selfie ui`.
