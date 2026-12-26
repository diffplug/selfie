// Writes Selfie's script in a live story's page (`ui/src/client/livePage.ts`) as the text the server adds to each
// `iframe.html`, since the server can't take the browser's types. `ui/test/live-story.test.ts` fails until it's run.
import { readFile, writeFile } from "node:fs/promises";
import { generatedLivePage, LIVE_PAGE_GENERATED, LIVE_PAGE_SOURCE } from "./live-page.ts";

await writeFile(LIVE_PAGE_GENERATED, generatedLivePage(await readFile(LIVE_PAGE_SOURCE, "utf8")));
