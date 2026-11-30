import type { Preview } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { Page } from "../src/client/App.tsx";
import { Shell } from "../src/client/Shell.tsx";
import { holdRecords } from "../src/client/stories/fixtures.ts";

const preview: Preview = {
  // Each pair's record as a page would have read it from a server, which a story can't ask, as Node made it.
  beforeEach: () => holdRecords(),
  // A story's page draws its diff in this browser after it renders, which Selfie's renderer can't see, so a
  // story counts as mounted only once nothing's still `data-pending`, as Storybook's own mount is otherwise.
  mount: (context) => async (ui?: unknown) => {
    if (ui != null) context.originalStoryFn = () => ui;
    await context.renderToCanvas();
    await waitFor(() => expect(context.canvasElement.querySelector("[data-pending]")).toBeNull(), { timeout: 15_000 });
    return context.canvas;
  },
  parameters: {
    layout: "fullscreen",
    // In the order someone moves through the app.
    options: {
      storySort: {
        order: ["Pages", ["Sign in", "Every story", "Batch", "Story", ["Comparing", "Notes", "Hunks", "Live", "States"], "Status"], "Parts", ["Story tree", "Top bar", "Feedback bar"], "Site"],
      },
    },
  },
  decorators: [
    (Story, { parameters }) => {
      // A page that's its own document, which brings its own look.
      if (parameters["bare"] === true) return <Story />;
      const dark = parameters["colorMode"] === "night";
      // What `ui/index.html` says on these elements, since Primer's themes and link rules read them.
      const root = document.documentElement.dataset;
      root["colorMode"] = dark ? "dark" : "light";
      root["lightTheme"] = "light";
      root["darkTheme"] = "dark";
      document.body.dataset["a11yLinkUnderlines"] = "true";
      return (
        <Shell colorMode={dark ? "night" : "day"}>
          <Page>
            <Story />
          </Page>
        </Shell>
      );
    },
  ],
};

export default preview;
