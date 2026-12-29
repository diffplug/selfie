import { defineEnvironment } from "selfie-render";
import { checkImage, prepareRunner } from "selfie-render/testing";
import { defineConfig } from "vitest/config";

// Here rather than in the test file, since vitest hides the output of a skipped file. Asked
// without pulling, since a test shouldn't start a large download on its own. On GitHub Actions
// the renderer's tests pull the same image at the same time, so these wait for it.
if (process.env.SELFIE_CLI_CONTAINER === undefined) {
  const { runner } = defineEnvironment();
  try {
    if (runner.kind === "container") {
      await (process.env.GITHUB_ACTIONS === "true" ? prepareRunner(runner) : checkImage(runner));
    }
    process.env.SELFIE_CLI_CONTAINER = "1";
  } catch (error) {
    process.env.SELFIE_CLI_CONTAINER = "0";
    console.log(
      `Skipping the container review tests: Docker or the pinned image is unavailable. ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
  },
});
