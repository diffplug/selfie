// Arguments in, one document and an exit code out. The work is the library's.
import { parseArgs, type ParseArgsConfig } from "node:util";
import { storybookHash, type render } from "selfie-render";
import { SELFIE } from "selfie-ui/command";
import { resolveRenderSettings } from "./config.ts";
import { decide, reviewHashOf } from "./decisions.ts";
import { compactReview, buildDiffDocument, buildRenderDocument, buildReviewDocument } from "./document.ts";
import { SelfieError } from "./errors.ts";
import { dirtyPaths, gitUserEmail, headSha, resolveCommit } from "./git.ts";
import { selfieHome } from "./paths.ts";
import { noteImage } from "./image.ts";
import { compareAsReviewed, openProject, type Project } from "./project.ts";
import { diffStory, renderBatch, review, runBuild } from "./review.ts";
import { isBatchId, StoreSchemaError, summarizeBatch } from "selfie-store";
import { pull, pullBatch, push, requireRemote, type Fetch } from "./sync.ts";
import type { ToolHost } from "./tool-host.ts";

const EXIT_OK = 0;
const EXIT_NEEDS_ATTENTION = 1;
const EXIT_COULD_NOT_RUN = 2;

const USAGE = `Usage: ${SELFIE} [--port <n>] [--native] [--no-build] [--no-open] [--dev]
       ${SELFIE} <command>

  With no command, opens every story of a built Storybook, running, to look at and write notes
  on, and serves it until stopped. With no built Storybook yet, the page says what to do. It first runs the
  config's buildCommand, unless --no-build, and opens a browser if it's at a terminal, unless
  --no-open. Run as a Dor Tool, it shows the page in its own pane and opens no browser. --dev, here
  and on ui, runs the review UI from a Selfie checkout's source, updating the page as it changes.

  render [--build | --no-build] [--story <pattern>]... [--native]
      Always renders a built Storybook, and records a batch. Prints what it recorded, and judges
      nothing. On render and review, --no-build confirms that an existing build is current,
      even if the checkout changed since it was used. --build runs the configured command.
      Exits 0 once a batch is recorded, even with failed stories, or 2 if it couldn't run.

  review [<batch>] [--compact] [--baseline <commit-or-batch>] [--build | --no-build] [--story <pattern>]... [--native]
      Prints a JSON diff of a batch against what history has approved. With no <batch>, uses the batch for this
      exact built Storybook, and records one only if there's none yet, so call render first to render
      again. --compact groups exact repeated changes and keeps every exception in full.
      --baseline compares with what that commit's history approved, or with that batch, for
      this review alone, and is how to look for flakiness: render twice, then review the second
      --baseline the first. Exits 0 if nothing blocks it, 1 if something does or
      anything differs from a --baseline, 2 if the review couldn't run.

  diff <batch> <story> [--baseline <commit-or-batch>]
      Paints what a story the batch changed differs by, compared as review compares it: its current
      image faded, with changed pixels red, what moved blue, and spacing yellow. Writes it as a PNG
      beside the images review exports, and prints its path and pixel diff. Exits 0 once it's
      written, or 2 if it couldn't be, as for a story that isn't changed.

  image <hash> [--box x,y,width,height] [--remote <url>]
      Exports the exact image a note names as a PNG, plus a crop if a box is given.
      Prints the paths and sizes. Only --remote can fetch a missing image.

  flakes [--times <n>] [--concurrency <n>] [--build] [--story <pattern>]... [--native]
      Renders a built Storybook --times times, 3 by default, and prints what wasn't the same each
      time, biggest difference first, with the images to look at. Records no batch and stores
      nothing. Exits 0 if every story held still, 1 if any didn't, 2 if it couldn't run.

  skill <name>
      Prints a guide for a coding agent, in the format of an agent skill.
      ${SELFIE} skill quickstart sets Selfie up in a repository, and
      ${SELFIE} skill fix-flakes makes every story render the same way every time.

  approve <batch> (--all | --story <pattern>...) [--review <hash>] [--actor <who>]
  unapprove <batch> (--all | --story <pattern>...) [--review <hash>] [--actor <who>]
      Use --review with the reviewHash from review to refuse a changed comparison.
      Approves what a batch changed, added, or removed, or undoes what's approved there. An
      approval counts from the batch's commit, for that commit and whatever comes after it, without
      rendering again. Works on a dirty tree. To say what's wrong with an image, write a note.

  ui [<batch>] [--port <n>] [--native] [--dev]
      Serves the review UI on loopback until stopped, and prints its URL. Opens at this batch, or
      else every story, each with its newest render. It renders only when someone asks it to on
      the page. Opens no browser by itself. Hosts the built Storybook on a port of its own, so a
      story's page links to the real thing.

  push [<batch>] [--remote <url>] [--native]
      Sends a batch to the remote, by default the newest from a clean tree at HEAD, with its
      built Storybook, and decisions if the token may decide. Needs its commit on GitHub. Safe to
      run again.

  pull [<commit> | <batch>] [--remote <url>] [--native]
      Takes the decisions a commit reaches from the remote, by default HEAD's, and the images they
      name, so a review here reads that commit as the remote does. Takes that commit's base too,
      the newest batch of the default branch it reaches that CI pushed, so a branch here can be told
      apart from it. Given a batch ID, takes that batch and its images, such as one CI rendered, and
      then does all that for its commit, so ${SELFIE} review <batch> shows its differences. Safe to run again.

Local data lives under ~/.config/selfie/<git-origin-slugified>/, or $SELFIE_HOME instead of
~/.config/selfie. A project configures Selfie in selfie.config.json at its Git top level, and
nowhere else. selfie alone, render, review, flakes, ui, push, and pull need one,
holding at least storybookDir and buildCommand, which only selfie alone and --build run, from that
top level. It may also set environment, initScript, settleMs, storyTimeoutMs, and hunkMergeDistance. A story pattern matches IDs, where * matches any run of characters.
`;

/** What a command reaches the outside through, so tests can supply their own. */
interface Context {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** Results only: exactly one document per command. */
  readonly stdout: (text: string) => void;
  /** Progress and messages for people. */
  readonly stderr: (text: string) => void;
  /** Opens a page for a person at a terminal. Not set for anything else, such as an agent. */
  readonly openBrowser?: ((url: string) => void) | undefined;
  /** The terminal showing this run's page in its own pane, if one is, which takes the place of a browser. */
  readonly toolHost?: ToolHost | undefined;
  readonly render?: typeof render;
  readonly signal?: AbortSignal;
  /** Defaults to the built client in `selfie-ui`. */
  readonly uiClientDir?: string;
  /** Defaults to the real one, post-quantum only over https. One given is its own transport. */
  readonly fetch?: Fetch;
}

const printJson = (context: Context, document: unknown) => context.stdout(`${JSON.stringify(document, null, 2)}\n`);

const parse = <Options extends NonNullable<ParseArgsConfig["options"]>>(args: string[], options: Options) => {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new SelfieError("usage", (error as Error).message);
  }
};

function positiveInteger(flag: string, value: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new SelfieError("usage", `${flag} must be a positive whole number, got ${value}.`);
  return number;
}

function noPositionals(command: string, positionals: readonly string[]): void {
  if (positionals.length > 0) throw new SelfieError("usage", `${command} takes no arguments, got "${positionals[0]}".`);
}

async function withProject(context: Context, work: (project: Project) => Promise<number>): Promise<number> {
  try {
    const project = await openProject({ cwd: context.cwd, env: context.env });
    try {
      return await work(project);
    } finally {
      project.close();
    }
  } catch (error) {
    // Only one that no migration starts from: docs/specs/renders.md -> Changing the schema.
    const where = `This project's store.db under ${selfieHome(context.env)}`;
    if (error instanceof StoreSchemaError && error.newer) {
      throw new SelfieError("newer-store", `${where} was set up by a newer Selfie. Update Selfie to use it. (${error.message})`);
    }
    // A missing column is one of the CLI's own tables from before a change to it.
    if (error instanceof StoreSchemaError || /no such column|has no column named/.test((error as Error).message)) {
      throw new SelfieError("old-store", `${where} is from an older Selfie. To keep its batches, follow https://github.com/diffplug/selfie/blob/main/OPERATIONS.md#resetting-a-project-store. If all local data is disposable, delete it and render again. (${(error as Error).message})`);
    }
    throw error;
  }
}

const RENDER_OPTIONS = {
  build: { type: "boolean" },
  native: { type: "boolean" },
  story: { type: "string", multiple: true },
} as const;

/** Only commands that record batches can confirm an existing build. */
const BUILD_OPTIONS = { ...RENDER_OPTIONS, "no-build": { type: "boolean" } } as const;

const SERVING_OPTIONS = {
  port: { type: "string", default: "0" },
  native: { type: "boolean" },
  dev: { type: "boolean" },
} as const;

function portFrom(value: string | undefined): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new SelfieError("usage", `--port must be a port number, got "${value}".`);
  return port;
}

/** Serves the review UI and the hosted Storybook until told to stop, saying where. */
async function serveReview(
  context: Context,
  project: Project,
  options: {
    readonly port: number;
    readonly native: boolean | undefined;
    /** Serve the review UI from its source. */
    readonly dev: boolean | undefined;
    /** Which batch's page to say to open, or else every story's. */
    readonly batchId: string | null;
    /** Run the config's `buildCommand` on the way up, and open a browser. */
    readonly forStories?: { readonly build: boolean; readonly open: boolean };
  },
): Promise<number> {
  const { native, forStories } = options;
  // Only here, so that no other command loads a web server.
  const [{ isBuiltStorybook, requireClientSource, serveReviewWithStorybook }, { localReviewSource, moveOldKept }] = await Promise.all([import("selfie-ui/local"), import("./ui.ts")]);
  // Before a build, which takes a while.
  if (options.dev === true) requireClientSource();
  const settings = await resolveRenderSettings(project.repo, { native });
  const dir = settings.storybookDir;
  await moveOldKept(project).catch((error: unknown) => context.stderr(`What this folder's pages kept before couldn't all be moved, and what wasn't is left where it was: ${(error as Error).message}\n`));
  if (forStories !== undefined) {
    const gitSha = forStories.build ? await runBuild(project, settings, context.signal, (line) => context.stderr(`${line}\n`)) : await headSha(project.repo);
    if (!isBuiltStorybook(dir)) context.stderr(`There's no built Storybook at ${dir} yet. The page says what to do.\n`);
    else {
      // Confirm this output only at startup. Later page renders still check for source edits.
      if (gitSha !== null) await project.checkBuild({ dir, hash: await storybookHash(dir), gitSha, dirty: await dirtyPaths(project.repo), mode: "confirm" });
    }
  }
  const servers = await serveReviewWithStorybook({
    source: (url) =>
      localReviewSource(project, {
        native,
        storybook: {
          dir,
          url,
          // Closing the servers waits for the page's request, which waits for this, so the store outlives it.
          renderStories: async (stories, onProgress) =>
            (await renderBatch(project, { native, stories, render: context.render, signal: context.signal, log: (line) => context.stderr(`${line}\n`), onProgress })).batch.id,
        },
      }),
    port: options.port,
    clientDir: context.uiClientDir,
    dev: options.dev,
    log: (line) => context.stderr(`${line}\n`),
    inToolHost: context.toolHost !== undefined,
    dir,
    readStorybookFile: (build, file) => project.storybooks.readGzippedFile(build, file),
  });
  try {
    const page = options.batchId === null ? "/" : `/batches/${options.batchId}`;
    const url = new URL(page, servers.review.url).href;
    printJson(context, { url, port: servers.review.port, batchId: options.batchId, storybookUrl: servers.storybook.url });
    context.stderr(`Serving ${url} until this is stopped.\n`);
    if (context.toolHost !== undefined) context.toolHost.serving({ port: servers.review.port, path: page });
    else if (forStories?.open === true) context.openBrowser?.(url);
    // Until the signal says to stop.
    await new Promise<void>((resolve) => {
      if (context.signal?.aborted) resolve();
      context.signal?.addEventListener("abort", () => resolve(), { once: true });
    });
  } finally {
    await servers.close();
  }
  return EXIT_OK;
}

/** What `selfie` alone does: every story of the Storybook, to look at and write notes on. */
function openEveryStory(args: string[], context: Context): Promise<number> {
  const { values, positionals } = parse(args, { ...SERVING_OPTIONS, "no-build": { type: "boolean" }, "no-open": { type: "boolean" } });
  noPositionals("selfie", positionals);
  const port = portFrom(values.port);
  return withProject(context, (project) =>
    serveReview(context, project, {
      port,
      native: values.native,
      dev: values.dev,
      batchId: null,
      forStories: { build: values["no-build"] !== true, open: values["no-open"] !== true },
    }),
  );
}

function batchOptionsFrom(values: ReturnType<typeof parse<typeof BUILD_OPTIONS>>["values"], context: Context) {
  if (values.build && values["no-build"]) throw new SelfieError("usage", "Choose only one of --build and --no-build.");
  return {
    build: values["no-build"] ? false : values.build,
    native: values.native,
    stories: values.story,
    render: context.render,
    signal: context.signal,
    log: (line: string) => context.stderr(`${line}\n`),
  };
}

function printTimings(context: Context, timings: Readonly<Record<string, number>>): void {
  const phases = Object.entries(timings).map(([phase, ms]) => `${phase.replace(/Ms$/, "")} ${ms} ms`);
  context.stderr(`Timings: ${phases.join(", ")}\n`);
}

async function dispatch(command: string | undefined, args: string[], context: Context): Promise<number> {
  switch (command) {
    case "render": {
      const { values, positionals } = parse(args, BUILD_OPTIONS);
      noPositionals(command, positionals);
      return withProject(context, async (project) => {
        const result = await renderBatch(project, batchOptionsFrom(values, context));
        printTimings(context, result.timings);
        printJson(context, buildRenderDocument(result));
        return EXIT_OK;
      });
    }
    case "flakes": {
      const { values, positionals } = parse(args, { ...RENDER_OPTIONS, times: { type: "string", default: "3" }, concurrency: { type: "string" } });
      noPositionals(command, positionals);
      const times = positiveInteger("--times", values.times);
      if (times < 2) throw new SelfieError("usage", "--times must be at least 2, since a flake is a difference between renders.");
      const concurrency = values.concurrency === undefined ? undefined : positiveInteger("--concurrency", values.concurrency);
      return withProject(context, async (project) => {
        const { findFlakes } = await import("./flakes.ts");
        const report = await findFlakes(project, { ...batchOptionsFrom(values, context), times, concurrency });
        printJson(context, { schemaVersion: 1, ...report });
        return report.flaky.length === 0 ? EXIT_OK : EXIT_NEEDS_ATTENTION;
      });
    }
    case "skill": {
      const { positionals } = parse(args, {});
      const [name, ...extra] = positionals;
      if (name === undefined || extra.length > 0) throw new SelfieError("usage", "Expected one skill name, such as fix-flakes.");
      const { readSkill } = await import("./skills.ts");
      context.stdout(await readSkill(name));
      return EXIT_OK;
    }
    case "review": {
      const { values, positionals } = parse(args, { ...BUILD_OPTIONS, baseline: { type: "string" }, compact: { type: "boolean" } });
      const [batch, ...extra] = positionals;
      if (extra.length > 0) throw new SelfieError("usage", "Expected at most one batch ID. A baseline goes in --baseline.");
      const given = Object.keys(BUILD_OPTIONS).filter((flag) => values[flag as keyof typeof BUILD_OPTIONS] !== undefined);
      if (batch !== undefined && given.length > 0) {
        throw new SelfieError("usage", `${batch} is already recorded, so --${given.join(", --")} can't apply. Call ${SELFIE} render first.`);
      }
      return withProject(context, async (project) => {
        const { baseline } = values;
        const result = await review(project, batch === undefined ? { ...batchOptionsFrom(values, context), baseline } : { batch, baseline });
        printTimings(context, result.timings);
        const document = buildReviewDocument(result);
        const output = values.compact ? compactReview(result, document) : document;
        if (result.given === null) await project.reviews.remember(document.batchId, reviewHashOf(result.comparison, false));
        printJson(context, output);
        const differs = result.given !== null && document.differences.length > 0;
        return document.blockers.length > 0 || differs ? EXIT_NEEDS_ATTENTION : EXIT_OK;
      });
    }
    case "diff": {
      const { values, positionals } = parse(args, { baseline: { type: "string" } });
      const [batch, story, ...extra] = positionals;
      if (batch === undefined || story === undefined || extra.length > 0) throw new SelfieError("usage", "Expected a batch ID and one story ID.");
      return withProject(context, async (project) => {
        printJson(context, buildDiffDocument(await diffStory(project, { batch, story, baseline: values.baseline })));
        return EXIT_OK;
      });
    }
    case "approve":
    case "unapprove": {
      const { values, positionals } = parse(args, {
        all: { type: "boolean" },
        story: { type: "string", multiple: true },
        actor: { type: "string" },
        review: { type: "string" },
      });
      const [batchId, ...extra] = positionals;
      if (batchId === undefined || extra.length > 0) throw new SelfieError("usage", "Expected exactly one batch ID.");
      if (Boolean(values.all) === Boolean(values.story?.length)) {
        throw new SelfieError("usage", "Say which renders: either --all, or one or more --story patterns.");
      }
      return withProject(context, async (project) => {
        const actor = values.actor ?? (await gitUserEmail(project.repo));
        if (actor === null) throw new SelfieError("usage", "No actor: set git config user.email, or pass --actor.");
        const decision = command === "approve" ? "approved" : "undone";
        const result = await decide(project, { batchId, decision, actor, reviewHash: values.review, stories: values.story ?? "all" });
        printJson(context, {
          batchId,
          decision,
          actor,
          decided: result.decided.map(({ story, state, imageHash }) => ({ story, state, imageHash })),
          skipped: result.skipped.map(({ story, state }) => ({ story, state })),
          undecided: summarizeBatch(result.comparison).undecided.map(({ story, state }) => ({ story, state })),
          unmatchedPatterns: result.unmatchedPatterns,
        });
        return result.unmatchedPatterns.length > 0 ? EXIT_NEEDS_ATTENTION : EXIT_OK;
      });
    }
    case "image": {
      const { values, positionals } = parse(args, { box: { type: "string" }, remote: { type: "string" } });
      const [hash, ...extra] = positionals;
      if (hash === undefined || extra.length > 0) throw new SelfieError("usage", "Expected one image hash.");
      const remote = values.remote === undefined ? null : requireRemote(values.remote, context.env, context.fetch);
      return withProject(context, async (project) => {
        printJson(context, await noteImage(project, hash, values.box, remote));
        return EXIT_OK;
      });
    }
    case "push": {
      const { values, positionals } = parse(args, { remote: { type: "string" }, native: { type: "boolean" } });
      const [batch, ...extra] = positionals;
      if (extra.length > 0) throw new SelfieError("usage", "Expected at most one batch ID.");
      const remote = requireRemote(values.remote, context.env, context.fetch);
      return withProject(context, async (project) => {
        printJson(context, await push(project, remote, { batch, native: values.native }));
        return EXIT_OK;
      });
    }
    case "pull": {
      const { values, positionals } = parse(args, { remote: { type: "string" }, native: { type: "boolean" } });
      const [commit, ...extra] = positionals;
      if (extra.length > 0) throw new SelfieError("usage", "Expected at most one commit or batch ID.");
      const remote = requireRemote(values.remote, context.env, context.fetch);
      return withProject(context, async (project) => {
        // A batch ID is a UUID, which no commit is named.
        if (commit !== undefined && isBatchId(commit)) {
          printJson(context, await pullBatch(project, remote, commit));
          return EXIT_OK;
        }
        const sha = commit === undefined ? undefined : await resolveCommit(project.repo, commit);
        if (sha === null) throw new SelfieError("usage", `"${commit}" isn't a commit here.`);
        printJson(context, await pull(project, remote, { commit: sha, native: values.native }));
        return EXIT_OK;
      });
    }
    case "ui": {
      const { values, positionals } = parse(args, SERVING_OPTIONS);
      const [batchId, ...extra] = positionals;
      if (extra.length > 0) throw new SelfieError("usage", "Expected at most one batch ID.");
      const port = portFrom(values.port);
      return withProject(context, async (project) => {
        if (batchId !== undefined) await compareAsReviewed(project, batchId);
        return serveReview(context, project, { port, native: values.native, dev: values.dev, batchId: batchId ?? null });
      });
    }
    default:
      throw new SelfieError("usage", `Unknown command "${command}". See ${SELFIE} --help.`);
  }
}

/** Runs one command to its exit code. Whatever goes wrong still prints one JSON document. */
export async function runCli(argv: readonly string[], context: Context): Promise<number> {
  const [command, ...args] = argv;
  if (command === "--help" || command === "-h" || command === "help") {
    context.stdout(USAGE);
    return EXIT_OK;
  }
  try {
    if (command === undefined || command.startsWith("-")) return await openEveryStory([...argv], context);
    return await dispatch(command, args, context);
  } catch (error) {
    const failure = error as Error & { readonly code?: unknown };
    const { message } = failure;
    // A remote's error carries the code it logged it under, which is how its log finds it.
    const id = error instanceof Error && "id" in error && typeof error.id === "string" ? error.id : null;
    context.stderr(id === null ? `selfie: ${message}\n` : `selfie: ${message}\nError code: ${id}\n`);
    // Its own code, if it has one, or else its name.
    const code = "code" in failure && typeof failure.code === "string" ? failure.code : failure.name;
    printJson(context, { error: { code, message, ...(id === null ? {} : { id }) } });
    return EXIT_COULD_NOT_RUN;
  }
}
