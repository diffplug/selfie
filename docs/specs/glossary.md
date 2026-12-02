# Glossary

> Canonical vocabulary for Selfie. Every other spec defers here when naming a concept; pick names from here first.

| Term | Meaning |
|---|---|
| **Image** | The pixel data: one rendered, fully opaque picture, identified by its image hash. Knows nothing about which story produced it. Transparency is never allowed (`docs/specs/store.md`). |
| **Image hash** | The full SHA256 that identifies an image in every store, as far as the clients sending it are honest and working (`docs/specs/store.md` → Image identity). |
| **Image key** | A store's private integer for an image. Meaningless to any other store. |
| **Render** | An image associated with a story, because it was generated for that story in a batch, and making one. A story's newest render is the one from the newest finished batch at HEAD that has it (`docs/specs/ui.md` → Screens). |
| **Environment** | What decides the pixels apart from the project's own input: the runner, its architecture, the browser and its flags, the viewport and scale, and the render recipe (`docs/specs/system.md`). Its ID is part of a render's name. |
| **Render batch** | One run of rendering. `batch` for short. It has a commit, an environment, and a render for each story it was asked for, which is an image or a failure. It also has an ID; the branch HEAD was on; whether the working tree was dirty; its story filter, if it wasn't asked for every story; its scale and viewport; the built Storybook it rendered, once kept; when it started and finished, and how many stories failed; and, if its pixels were rendered earlier, the batch that did (`docs/specs/renders.md`). |
| **Reference** | What a story is compared with at a commit: the image of the newest approval that commit's history reaches (`docs/specs/renders.md` → Approvals). A story with none has no reference. Code and the page still say "golden" for it, as in `goldenHash`, until that's renamed. |
| **Hunk** | One region where a pair of images differ: a box on each side, and what kind of change it is. The differ cuts a pair into hunks from the two images alone (`docs/specs/cli.md` → Review). |
| **Hunk group** | A story's hunks near enough each other to show together, within `hunkMergeDistance`. Only for showing: it never changes a comparison, a crosscut, or what a decision is on (`docs/specs/cli.md` → Review). |
| **Crosscut** | One change repeated across stories: hunks in 2 or more stories whose two sides are the same size and hold the same pixels, and any other hunk of that size within a level of them (`docs/specs/ui.md` → Screens). Grouped by what its hunks hold, across stories, where a hunk group is by where hunks are, in one story. Not "delta" or "group". |
| **Record** | What the differ makes of a pair of images: its `PixelDiff`, and each hunk's key, kept by both image hashes as a derived blob (`docs/specs/system.md` → A pair's record). A cache of the two images: whoever lacks one works it out from them. |
| **Baseline** | What `selfie review --baseline` compares with, for one review: a batch, or a commit's history. |
| **Rejection** | Saying a story's image is wrong, for an agent to act on: what's wrong, on that image, and maybe a box of it. It waits on the shelf until it's copied to the agent, and the image reads as rejected while it's open and not approved. Never a decision, so it never blocks a commit or reaches another store (`docs/specs/feedback.md`). |
| **Note** | What a rejection is kept as, with what's been said about it since. The CLI and code still say note, as in `selfie notes` and `Note`, until that's renamed (`docs/specs/feedback.md`). |
| **Shelf** | Every open rejection, docked on every screen, with the way to copy them all to an agent (`docs/specs/feedback.md` → The shelf). |
| **Session** | Whose notes these are: a local Git worktree's top folder (`docs/specs/feedback.md`). |
| **Approval** | A person's or agent's acceptance of a render, or of a story being gone, at the commit of the batch it was made on. It counts wherever that commit's history reaches, and may be made before the change is pushed (`docs/specs/renders.md` → Approvals). |
| **Base** | The batch of the default branch that a batch's changes approved earlier are told apart from (`docs/specs/renders.md` → Approved since a base). |
| **Decision** | An approval, or an undo of one, recorded against a render name, an image hash or a removal, and a commit (`docs/specs/renders.md` → Decisions). An undo is kept as an approval is, so it reaches every store the approval did. A rejection isn't a decision. |
| **Undecided** | A changed, added, or removed render that isn't approved: never approved, or its approval undone. It's what blocks a batch, and what a writer has to look at. |
| **Render name** | What identifies a render across batches and stores: its story ID, with any render variant in it, and its environment ID. |
| **Render state** | How a batch's render compares with its reference: unchanged, changed, added, removed, or failed (`docs/specs/renders.md`). |
| **Project** | One GitHub repository's cloud render data, held in its own D1 database. Exists once the Worker lists that repository in its own code (`docs/specs/cloud.md` → Projects). |
| **Store** | One place that holds images, their metadata, and built Storybooks: a local store on a machine, or a project's cloud store. |
| **Hosted Storybook** | The Storybook `selfie ui` serves on an origin of its own: the built directory, and each kept built Storybook (`docs/specs/access.md` → Local review server). |
| **Built Storybook** | The finished output of building a Storybook, which is what Selfie hosts and renders. It's named by the hash of its files, and kept so a batch's stories can still be opened (`docs/specs/store.md` → Built Storybooks). "Build" alone only ever means the verb, or the command that does it. |
