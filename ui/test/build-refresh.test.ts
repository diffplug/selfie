// An external build changes neither the latest batch nor the page's focus.
import { expect, test, vi } from "vitest";
import { hooks, run } from "./hookRunner.ts";
import { setupOf, unrendered, view } from "../src/client/stories/everyStory.ts";

test("a story rechecks a stale build until a rebuild, even with uncommitted changes", async () => {
  const story = unrendered("button--primary");
  const checked = (staleBuild: boolean) => view([story], { canRender: !staleBuild, setup: setupOf({ staleBuild, uncommitted: ["button.ts"] }) });
  const fetchStories = vi.fn().mockResolvedValueOnce(checked(true)).mockResolvedValue(checked(false));
  vi.resetModules();
  vi.doMock("react", () => hooks);
  vi.doMock("../src/client/api.ts", () => ({ fetchStories }));
  vi.stubGlobal("window", new EventTarget());
  const page = { hidden: true };
  vi.stubGlobal("document", page);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const { useStories } = await import("../src/client/hooks.ts");
    const storyPage = run(() => useStories(null, false));
    try {
      await vi.advanceTimersByTimeAsync(2000);
      expect(storyPage.current().view?.canRender).toBe(false);
      expect(fetchStories).toHaveBeenCalledTimes(1);
      page.hidden = false;
      await vi.advanceTimersByTimeAsync(2000);
      expect(storyPage.current().view?.canRender).toBe(true);
      await vi.advanceTimersByTimeAsync(4000);
      expect(fetchStories).toHaveBeenCalledTimes(2);
    } finally {
      storyPage.unmount();
    }
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.doUnmock("react");
    vi.doUnmock("../src/client/api.ts");
  }
});
