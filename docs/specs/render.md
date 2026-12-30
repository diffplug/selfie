# Render

> Status: partly built — the `selfie-render` library renders a built Storybook and reports PNGs. `selfie review` calls it (`docs/specs/cli.md`); see `## Future`.
>
> - See `docs/specs/glossary.md` for image, render, environment, and batch.
> - Owns how a story becomes a PNG: the environment's shape and ID, rendering, and the manifest. `docs/specs/system.md` → Rendering environments owns the rules this implements. `docs/specs/store.md` owns image identity and decoding.

## Environment

Source of truth: `render/src/environment.ts`, `render/src/worker/protocol.ts`; tests in `render/test/environment.test.ts`.

A `RenderEnvironment` is a typed object:

| Field | Default |
|---|---|
| `runner` | `{ kind: "container", image: "mcr.microsoft.com/playwright@sha256:741f…b2d1fc7", platform: "linux/arm64" }`, or `{ kind: "native", os, osRelease, arch }` |
| `browserFlags` | `--disable-lcd-text`, `--font-render-hinting=none`, `--disable-partial-raster` (rationale) |
| `viewport` | 1200×900, for a story that declares no viewport of its own |
| `scale` | 1 |

- **Must refuse a container image that isn't exactly `name@sha256:<digest>`**, including one that also has a tag.
- **Must refuse a container platform that isn't exactly `os/arch`**, such as `linux/arm64/v8`, since the runner check compares only those two ([Render](#render)).
- **Must keep one ID format:** `container-<os>-<arch>-<hash>` or `native-<os>-<arch>-<hash>`, where the hash is 16 hex digits and the prefix is the environment's kind (`docs/specs/renders.md` → Environment kinds). `environmentId()` is what a render's name carries (`docs/specs/renders.md` → Render names).
- **Must hash the image digest and platform, or the native OS, OS release, and architecture; the browser flags; viewport; scale; `recipe`; and the Playwright version.**
- **Never hash an image's registry, the order of flags, or the order of properties**, since they can't change pixels.
- **Never hash `settleMs` or `initScript`.** They are project input like story code, so changing them keeps the environment, and a story they change reads as changed. The manifest records both (rationale).
- **Never hash a story's declared viewport.** It's project input like story code, so declaring one keeps the environment, and that story reads as changed ([A story's viewport](#a-storys-viewport)) (rationale).
- **Must refuse a browser flag given twice**, since the ID sorts flags and Chromium's last duplicate wins.
- **Must take everything else that can decide pixels from the environment's `recipe`**, which the worker reads directly, and which starts from `DEFAULT_RECIPE`:

| Setting | Default |
|---|---|
| `origin` | `http://127.0.0.1:6199` |
| `renderGlobal` | `__SELFIE_RENDER__` |
| `locale`, `timezoneId` | `en-US`, `UTC` |
| `colorScheme`, `reducedMotion`, `forcedColors` | `light`, `reduce`, `none` |
| `fixedTime` | `2026-01-15T12:00:00.000Z`, or null for the real time |
| `networkQuietMs`, `networkQuietBoundMs` | 100, 15000 |
| `loadImages` | `true` |
| `screenshot` | `{ animations: "disabled", caret: "hide", scale: "device", fullPage: true }` |

- **Must let a project set any of those, and get a new environment by changing one**, since they're hashed like the rest (rationale).
- **Must refuse overrides holding a setting the environment doesn't have, at any depth, anything but an object where settings go, or a value it can't use**, so a typo can't quietly render the default.
- **Must refuse a locale not in its canonical spelling**, like `DE-de` or `de_DE` for `de-DE`, so one locale can't be two environments.
- **Never let a project set `waitSequence`, `headless`, or `serviceWorkers`.** The first says what the worker does, a container has no display, and a service worker could answer requests that the worker has to (rationale).
- **Must bump `waitSequence` when the order of waits changes.**
- **Must pass `--use-mock-keychain --password-store=basic` on every browser launch, and keep them out of the environment and its ID** (rationale).
- **Must refuse a native environment recorded on a different machine**, so its ID can't claim an OS it didn't run on. `{ kind: "native" }` in `defineEnvironment` means this machine.
- **Must warn through `log` and in the manifest's `warnings` that a native batch's images won't match other machines.**

## Render

Source of truth: `render/src/render.ts`, `render/src/runners.ts`, `render/src/worker/worker.ts`, `render/src/worker/build.ts`; tests in `render/test/render.container.test.ts`, `render/test/prepare-runner.test.ts`, `render/test/worker.test.ts`, `render/test/container-args.test.ts`, `render/test/build.test.ts`, with the fixture in `render/test/fixtures/storybook/`.

- **Must render the `type: "story"` entries of the built Storybook's `index.json`, sorted by ID.** Docs entries are never rendered. A filter is a list of ID patterns where `*` matches any run of characters. A pattern that matches nothing is a manifest warning.
- **Must answer every browser request in the worker, from the built Storybook directory, on the recipe's fixed origin.** No server listens. Any path but those below gets a 404, since a request nobody answers holds the network wait to its bound. The wait's error names what was still in flight. The same worker runs in both runners, so the only difference between them is where it runs.
- **Must answer a path only with the built Storybook's own file of exactly that name, case and all, or with a directory's `index.html`**, from its regular files as listed once when the worker starts, which are the files `storybookHash` hashes (rationale). So a name only a case-insensitive filesystem would find, a symlink, a path outside the built Storybook, and a directory with no `index.html` all get a 404.
- **Must abort any request that leaves the origin, in both runners.** It is reported on the story and doesn't fail it.
- **Must close every WebSocket before it connects, in both runners, and report it on the story as a `request` error** (rationale). The page sees it close with code 1006 and never open. It doesn't fail the story.
- **Must check the runner before clearing any output:** a native environment against this machine, and for a container, Docker and the image on the declared platform, pulling it if absent. That check compares the OS and architecture `docker image inspect` reports with the declared platform (rationale), so a digest for another platform is refused, and so is a multi-platform digest unless the declared platform is the host's. **Must use a single-platform digest for any other platform.**
- **Must say, when a container worker doesn't start and the image's platform isn't the one Docker reports running (`docker version`'s server OS and architecture), that the image ran under emulation, and name `--native` and a digest for Docker's own platform as the ways around it**, keeping only the first line of the cause in place of the browser's logs.
- **Must bound the image pull to 15 minutes across both attempts.** On GitHub Actions the first attempt gets three minutes. Elsewhere it gets the full budget. **May retry once within the remaining time after a timeout or transient network or registry error**, keeping the digest and platform. **Never retry after cancellation.**
- **Must run a container with no network, no capabilities, a read-only root, read-only mounts except the output directory, a non-root user, and only `HOME` in its environment.** Never pass credentials or the host's environment into it. It runs by digest with `--pull=never`, so it works offline once pulled and can't use a different image.
- **Must give each story a fresh browser context.**
- **Must wait, in order, for:** the page load, with the story at its viewport ([A story's viewport](#a-storys-viewport)), Storybook's render phase, no request in flight for the network quiet period; with `loadImages`, every image made eager and synchronous, the network quiet again, and every image decoded; `document.fonts.ready`, `settleMs` (default 100 ms), and two animation frames. Then it screenshots the whole page, with `animations: "disabled"`, so an image is at least the story's viewport's size and may be taller or wider (rationale). Content in an inner scroller, or a layout fixed to the viewport's height, shows only what the viewport does.
- **Must not treat Storybook's `errored` phase as final.** A play failure passes through it on the way to `completed`, so the error display, `aborted`, and the timeout are what fail a story (rationale).
- **Must bound every wait.** `storyTimeoutMs` (default 60 s) bounds a story from context to screenshot. The network wait alone is soft and independent of it: it records an error after 15 s and renders anyway. The worker exits on its own at a deadline derived from the story count, so a container outlives no host process.
- **Must refuse a `settleMs` or `storyTimeoutMs` that isn't whole milliseconds, a `storyTimeoutMs` under 1, or either over 2³¹ − 1**, the longest delay a Node timer holds (rationale). `checkTimings` is that check, for a caller to run before a render. **Must cap the run's deadline at 2³¹ − 1 ms**, about 24.8 days, however many stories there are.
- **Must treat a story's failure as data.** A thrown render, Storybook's error display, or a timeout marks that story `failed` and the batch continues. A browser crash relaunches the browser for later stories, and a relaunch that fails is tried again by the next story. A worker crash marks the unreported stories `failed`.
- **Must throw a `RenderError` only on an abort, or when no story could be attempted**, such as a missing `index.json`, a runner that can't run, a browser that won't launch, or a locale or time zone the browser refuses.
- **Must call `onProgress` with `started` once, as the first story starts, and with `finished` as each story finishes, failed or not.** Each carries `finished` and `total`. Preparing the runner, pulling an image, and launching the browser all come before `started`, which the worker reports in its own event. With no stories to render it's never called, and a worker crash ends the calls early.
- **Must say `failed` in a story's line of human progress whenever `failureOf` gives it a failure** ([Manifest](#manifest)) (rationale).
- **Must clear only `manifest.json` and `stories/` in the output directory.**
- **Must remove every container it starts**, on success, timeout, and abort. Each is `--rm` with a unique name and the label `selfie-render`.
- **Must stop when `signal` aborts, and reject with the `RenderError` `Render aborted.`** While the runner is being checked, that stops the check or the pull, and clears no output. After that it stops the worker, which exits on SIGTERM and takes its browser with it, rendering no further story.
- **May render at most 6 stories at once by default**, or fewer if the machine has fewer CPUs. Concurrency is not part of the environment (rationale).

## A story's viewport

Source of truth: `render/src/worker/viewport.ts`, `declaredViewport` and `renderStory` in `render/src/worker/worker.ts`; tests in `render/test/viewport.test.ts`, `render/test/render.container.test.ts`.

A story lays out at the viewport it declares, which Storybook's manager would apply by resizing its iframe. Selfie opens `iframe.html` itself, so the worker does the manager's part. `index.json` doesn't say what a story declares.

- **Must read a story's declaration from the running story, as soon as Storybook has loaded it:** `globals.viewport` from `currentRender.storyContext()`, which holds what the story, its component, and the project's `initialGlobals` say, as `{ value, isRotated }` or a bare name. With no value there, `parameters.viewport.defaultViewport` and `defaultOrientation`, as an older Storybook has them.
- **Must find a size as Storybook's manager does, in this order:** a value of the toolbar's form, like `390-844` or `390px-844px`, each side at least 40; then a name in `parameters.viewport.options`, or else `viewports`, which Storybook has already merged from the project and the story; and with neither of those, Storybook's own `mobile1`, `mobile2`, `tablet`, and `desktop`. `isRotated` swaps the sides.
- **Must render a story that declares a size other than the environment's in a new context of that size, from a new page load**, discarding the first load and what it reported, so the story mounts and plays at that size, and nothing it stored comes along (rationale). A story that doesn't is rendered by the load it began with.
- **Must keep the environment's scale and full-page screenshot at a declared size**, so a tall story still grows past it.
- **Must render at the environment's size, and report a value it can't turn into whole pixels**, such as a percentage or an unknown name, as that story's `viewport` error and a manifest warning naming the story, rather than do as the manager does and fall back to its first option. It changes no status (rationale).

## Freezing timers

Source of truth: `render/src/worker/worker.ts`.

Browser options don't stop a project's own JavaScript timers. A project freezes them itself:

- **Must set `window.__SELFIE_RENDER__ = true` before any story code loads.** A project's code may test it to stop blinks and other timers (rationale).
- **May take an `initScript`**, applied before story code runs, in every frame. This reaches a freeze the project already gates on its own name, such as `window.__ARGOS_SNAPSHOT__ = true;`, and can add a style.

## Manifest

Source of truth: `render/src/manifest.ts`, `storyError` in `render/src/worker/protocol.ts`, and `renderStory` in `render/src/worker/worker.ts`; tests in `render/test/manifest.test.ts`, `render/test/protocol.test.ts`, `render/test/render.container.test.ts`.

`manifest.json`, written atomically once render finishes:

| Field | Meaning |
|---|---|
| `schemaVersion` | 1 |
| `environmentId`, `environment`, `recipe` | What the pixels were asked to be |
| `settleMs`, `initScriptSha256` | The project input that can also decide pixels |
| `runtime` | What ran: browser, Playwright, Node, OS, and architecture. Null if no story needed a browser |
| `startedAt`, `durationMs`, `warnings` | About the batch |
| `totals` | Counts of `stories`, and of those `failed` by `failureOf` |
| `stories[]` | `id`, `title`, `name`, `status`, `file`, `width`, `height`, `viewport`, `pngSha256`, `errors`, `durationMs` |

- **Must write file paths relative to the manifest.** `file` is null on a failed story.
- **Must say in a story's `viewport` the window it laid out in, in CSS pixels:** what it declared, or else the environment's. It's null only if the worker never reported that story. `width` and `height` are its image's, which full-page and the scale make different.
- **Must name a story's file `storyPathName(id) + ".png"`, where `storyPathName` is only `[A-Za-z0-9_-]`, cut to 80 characters, then a hyphen and 10 hex digits of the ID's SHA256**, since an ID comes from the built Storybook: the name can't climb out of its directory or outgrow a filesystem's limit, and IDs differing only by case or punctuation stay apart on any filesystem.
- **`pngSha256` is not the image hash**, which `docs/specs/store.md` → Image identity defines over decoded pixels.
- **Must report a play function failure under the source `play`, from Storybook's `playFunctionThrewException` channel event, and keep `status: "ok"`**, since the story still rendered and has an image. The console error it also logs stays under `console`.
- **May report other `errors` on an `ok` story:** console errors, page errors, and failed requests that didn't stop the render. Each has a `source`: `render`, `timeout`, `play`, `page`, `console`, `request`, `viewport`, or `worker`.
- **Must keep a story's first 20 errors of each source, and drop only the rest of that source**, so its errors name every source it had, however much its page logs (rationale).
- **Must strip terminal escape sequences from an error's message, and then cut it to 400 characters** (rationale).
- **`failureOf(story)` is what says a story failed**, and the message `selfie review` records for it (`docs/specs/cli.md` → What blocks): every error of a `failed` story, the `play` errors of an `ok` one, and nothing for an `ok` story without one.

## Render identity

Source of truth: `render/src/identity.ts`; tests in `render/test/identity.test.ts`.

`storybookHash(storybookDir, onFile?)` returns a SHA256 of a built Storybook alone, or null if it's missing, loses a file while it's read, or holds a symlink, for naming the built Storybook that rendered a batch. `onFile` sees the bytes it hashes. **Must reject, never give null, when `onFile` rejects or the build can't be read for another reason.** `renderIdentity({ storybookDir, environment, initScript, settleMs }, observedBuild?)` returns one string that changes whenever a render of that built Storybook could change, for `docs/specs/cli.md` → Recording only if necessary to recognize it by. It lives beside `render`, so a new render option that can change pixels sits next to what it has to update.

- **Must use the supplied `storybookHash` result, including null, when the caller has already read the build for that observation.** Otherwise read it here.
- **Must depend on all of these, so that any one changing changes the identity:**

| Input | From |
|---|---|
| The built Storybook | A SHA256 of every file's relative path and bytes, sorted by path. **Never use a file's size or time** |
| The environment | Its ID |
| The init script | Its SHA256, or nothing if there's none. An empty script isn't no script |
| The settle time | `settleMs`, or nothing if it isn't given |
| The renderer | A SHA256 of the package's own source, so a change to render code or a default such as `settleMs` changes it in a checkout, where the package's version never changes |

- **Must leave out of the built Storybook's hash exactly this text, of exactly these files, and nothing by a pattern over paths**, since it differs between builds of one source, and nothing in a built Storybook loads these files (`docs/specs/cli.rationale.md` → Recording only if necessary):

| File, from the built Storybook's root | Text |
|---|---|
| `project.json` | A leading `{"generatedAt":<digits>,` |
| `manifests/components.html` | The first `Generation took <strong><number>s</strong>` |

- **Must return null for a native environment**, since its ID doesn't describe everything about its machine.
- **Must return null for a built Storybook holding anything but files and directories**, since what a symlink reaches isn't in its hash, and for one that's missing.

## API

Source of truth: `render/src/index.ts`.

`selfie-render` is a library, and `docs/specs/cli.md` is its CLI. It exports `render(options)`, `renderIdentity(options)`, `defineEnvironment(overrides)`, `environmentId(environment)`, `checkTimings({ settleMs, storyTimeoutMs })`, `filterStories(stories, patterns)`, which keeps whatever it is given that has an `id`, `unmatchedPatternWarning(pattern)`, `failureOf(story)`, `storyPathName(id)`, `storybookHash(storybookDir, onFile?)` ([Render identity](#render-identity)), `readStoryIndex(storybookDir)`, the stories in a build's `index.json` sorted by ID, `readStoriesInOrder(storybookDir)`, the same in the order the build lists them, `MANIFEST_FILE`, `RenderError`, `EnvironmentError`, and the types above, with `RenderProgressEvent` for `onProgress`. `selfie-render/testing` exports what a stand-in for `render` needs in another package's tests, so that it can't drift from what `render` writes, and `checkImage(runner)`, which never pulls, and `prepareRunner(runner)`, for another package's container tests to decide whether they can run. A native runner is `defineEnvironment({ runner: { kind: "native" } })`. `render` writes human progress to its `log` option, which defaults to stderr.

## Future

### Possible later work

- **Named environments.** A project holds one environment, so one review can't render both `desktop` at 1200×900 1× and `phone` at 390×844 2×, which a phone layout would want, past what a story's own viewport does at the project's one scale. Each story would then be rendered and approved once per environment. Batches and render names already carry the environment, so this adds to the config and to `selfie review`. The store compares every environment of one kind (`docs/specs/renders.md` → Environment kinds), so it would also need a way to keep two named ones apart.
- **Other images.** Only arm64 has a default. An x86-64 project today names its own digest and platform, and gets a different ID. On an x86-64 machine the default runs under emulation, where Chromium may not start ([Render](#render) says what the error names). Open: whether two x86-64 machines agree with a default x86-64 image, and how someone there reviews against approvals made from arm64 renders.
