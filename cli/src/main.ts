#!/usr/bin/env node
import { runCli } from "./cli.ts";
import { openInBrowser } from "./open.ts";
import { takeToolHost } from "./tool-host.ts";

// Before anything starts a process, which would inherit the run's key.
const toolHost = takeToolHost(process.env);

const abort = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  // Through the signal, so a render stops its container rather than leaving it to its deadline.
  process.once(signal, () => {
    abort.abort();
    // A command has this long to finish, such as a render stopping its container, before the signal stops it anyway.
    // The handler is gone, so this one ends the process as the signal does by default.
    setTimeout(() => process.kill(process.pid, signal), 10_000).unref();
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
  toolHost,
  signal: abort.signal,
});
