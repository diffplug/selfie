// What `generate-live-page.ts` writes, kept apart so a test can check what's written is up to date.
import { stripTypeScriptTypes } from "node:module";

/** Where Selfie's script in a live story's page is, and where the text the server adds is written. */
export const LIVE_PAGE_SOURCE = new URL("../src/client/livePage.ts", import.meta.url);
export const LIVE_PAGE_GENERATED = new URL("../src/shared/live-page.generated.ts", import.meta.url);

/** The generated module, holding the script as JavaScript, from its TypeScript. */
export function generatedLivePage(typescript: string): string {
  // As the repository holds it, whatever line ends a checkout gives it.
  const script = stripTypeScriptTypes(typescript.replace(/\r\n/g, "\n"))
    .replace(/\n\s*export \{\s*\};?\s*$/, "")
    .trim();
  if (/<\/script/i.test(script)) throw new Error("The live story script can't be put in a page, since it holds the end of a script.");
  return [
    "// Written by ui/scripts/generate-live-page.ts from ui/src/client/livePage.ts, so change that and run",
    "// `pnpm --filter selfie-ui generate:live-page` rather than change this.",
    `export const LIVE_PAGE_SCRIPT = ${JSON.stringify(script)};`,
    "",
  ].join("\n");
}
