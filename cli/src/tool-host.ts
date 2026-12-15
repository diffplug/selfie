// Tells the terminal that's running Selfie as a Dor Tool where its page is, so it shows it in the same pane:
// https://dor.tools/protocol/ and docs/specs/cli.md -> As a Dor Tool.
import { closeSync, openSync, writeSync } from "node:fs";

/** The terminal that's showing this run's page. */
export interface ToolHost {
  readonly serving: (page: { readonly port: number; readonly path: string }) => void;
}

const KEY = "DOR_TOOL_KEY";

/** Its controlling terminal, never stdout, which is a command's one document. */
function writeToTerminal(text: string): void {
  let terminal: number | undefined;
  try {
    // Windows needs the device's path and read access: Node opens a bare `CONOUT$` as a file.
    terminal = openSync(process.platform === "win32" ? String.raw`\\.\CONOUT$` : "/dev/tty", "r+");
    writeSync(terminal, text);
  } catch {
    // With no terminal there's no host to tell, and the address is printed either way.
  } finally {
    if (terminal !== undefined) closeSync(terminal);
  }
}

/**
 * The host this run was started by, or undefined if none was. Takes the run's key out of `env`, since whoever holds it
 * can speak for Selfie, and a project's build command is started with the same environment.
 */
export function takeToolHost(env: NodeJS.ProcessEnv, write = writeToTerminal): ToolHost | undefined {
  const key = env[KEY];
  delete env[KEY];
  if (key === undefined || !/^[A-Za-z0-9_-]{22}$/.test(key)) return undefined;
  return { serving: ({ port, path }) => write(`\x1b]367;serve;${JSON.stringify({ v: 1, port, path })};${key}\x1b\\`) };
}
