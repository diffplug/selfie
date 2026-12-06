#!/usr/bin/env node
import { runCli } from "./cli.ts";
import { openInBrowser } from "./open.ts";

/** How long a command has to finish once signalled, such as a render stopping its container, before the signal stops it anyway. */
const STOP_GRACE_MS = 10_000;

const abort = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  // Through the signal, so a render stops its container rather than leaving it to its deadline.
  process.once(signal, () => {
    abort.abort();
    // The handler is gone, so this one ends the process as the signal does by default.
    setTimeout(() => process.kill(process.pid, signal), STOP_GRACE_MS).unref();
  });
}

// Through `exitCode`, so stdout finishes flushing to a pipe before the process ends.
process.exitCode = await runCli(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  // Only for a person at a terminal: nothing should open a browser for an agent or a script.
  openBrowser: process.stdout.isTTY ? openInBrowser : undefined,
  signal: abort.signal,
});
