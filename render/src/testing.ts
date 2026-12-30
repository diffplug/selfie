// For a stand-in for `render`, so one written in another package's tests can't drift from
// what the real one writes.
export { STORIES_DIR, storyFileName, totalsOf, writeManifest } from "./manifest.ts";

// For another package's container tests, to decide whether they can run.
export { checkImage, prepareRunner } from "./runners.ts";
