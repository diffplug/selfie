// What a live story's page says about what it showed, and what an agent is told of a note on one:
// docs/specs/feedback.md -> Live notes.
import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { generatedLivePage, LIVE_PAGE_GENERATED, LIVE_PAGE_SOURCE } from "../scripts/live-page.ts";
import type { LiveNote, Note } from "../src/shared/api.ts";
import { textForAgent } from "../src/client/keptNotes.ts";
import {
  describeLiveReport,
  LIVE_STORY_PROTOCOL,
  liveBoxReportOf,
  liveStateOf,
  MAX_LIVE_ELEMENTS,
  MAX_LIVE_STEPS,
  MAX_LIVE_TEXT,
  withLiveStoryScript,
  type LiveElement,
  type LiveReport,
} from "../src/shared/live-story.ts";

const BUTTON: LiveElement = { tag: "button", role: "button", name: "Save", text: "Save", selector: "#save", value: null };

describe("the script in a live story's page", () => {
  test("is what the server adds, up to date with its source", async () => {
    const written = await readFile(LIVE_PAGE_GENERATED, "utf8");
    expect(written.replace(/\r\n/g, "\n"), "Run `pnpm --filter selfie-ui generate:live-page`.").toBe(generatedLivePage(await readFile(LIVE_PAGE_SOURCE, "utf8")));
    // The script can import nothing, so it has its own copy of each of these.
    for (const copied of [`PROTOCOL = "${LIVE_STORY_PROTOCOL}"`, `MAX_TEXT = ${MAX_LIVE_TEXT};`, `MAX_STEPS = ${MAX_LIVE_STEPS};`, `MAX_ELEMENTS = ${MAX_LIVE_ELEMENTS};`]) {
      expect(await readFile(LIVE_PAGE_SOURCE, "utf8")).toContain(copied);
    }
  });

  test("runs first in the page, before anything of the story's", () => {
    const [script] = /<script>[\s\S]*?<\/script>/.exec(withLiveStoryScript("<title>x</title>"))!;
    expect(withLiveStoryScript('<!doctype html><html><head lang="en"><title>x</title></head>')).toBe(`<!doctype html><html><head lang="en">${script}<title>x</title></head>`);
    expect(withLiveStoryScript("<!DOCTYPE html><title>x</title>")).toBe(`<!DOCTYPE html>${script}<title>x</title>`);
    expect(withLiveStoryScript("<title>x</title>")).toBe(`${script}<title>x</title>`);
    // `<header>` isn't the head.
    expect(withLiveStoryScript("<header>x</header>")).toBe(`${script}<header>x</header>`);
  });
});

describe("what a live story's page says", () => {
  test("is kept only as far as it makes sense, since the story's own code can say anything", () => {
    expect(liveStateOf(null)).toBeNull();
    expect(liveStateOf("a page")).toBeNull();
    const state = liveStateOf({
      storyFile: "./src/Button.stories.tsx",
      scroll: { x: 0.4, y: "far" },
      hovered: { ...BUTTON, name: `Save\n\u0007now${"!".repeat(500)}` },
      focused: { tag: "" },
      steps: [...Array.from({ length: MAX_LIVE_STEPS + 3 }, () => ({ did: "clicked", element: BUTTON })), { did: "deleted the repository", element: BUTTON }],
    })!;
    expect(state.storyFile).toBe("./src/Button.stories.tsx");
    expect(state.scroll).toEqual({ x: 0, y: 0 });
    expect(state.hovered!.name).toBe(`Save now${"!".repeat(MAX_LIVE_TEXT - "Save now".length)}`);
    expect(state.focused).toBeNull();
    // The newest, and only what a step can be.
    expect(state.steps).toHaveLength(MAX_LIVE_STEPS - 1);
  });

  test("names at most so many elements in a box, and says how many more", () => {
    expect(liveBoxReportOf({ elements: "all of them" })).toBeNull();
    const report = liveBoxReportOf({ elements: Array.from({ length: MAX_LIVE_ELEMENTS + 2 }, () => BUTTON), more: 5 })!;
    expect(report.elements).toHaveLength(MAX_LIVE_ELEMENTS);
    expect(report.more).toBe(7);
  });

  test("is told to an agent quoted, as the page's own words", () => {
    const report: LiveReport = {
      storyFile: "./src/Button.stories.tsx",
      scroll: { x: 0, y: 120 },
      hovered: BUTTON,
      focused: { tag: "input", role: "textbox", name: "Name", text: "", selector: "input#name", value: "Ned" },
      steps: [
        { did: "clicked", key: null, element: BUTTON },
        { did: "pressed", key: "Enter", element: BUTTON },
      ],
      inBox: { elements: [BUTTON], more: 2 },
    };
    expect(describeLiveReport(report, { x: 1, y: 2, width: 3, height: 4 }).split("\n")).toEqual([
      "What the live story's page said, which the story's own code could have changed:",
      "> Story file: ./src/Button.stories.tsx",
      "> Scrolled to 0, 120",
      '> In the box: button "Save" (#save); and 2 more',
      '> Under the pointer: button "Save" (#save)',
      '> Focus: textbox "Name" (input#name), holding "Ned"',
      '> Before this, they clicked button "Save" (#save); then pressed Enter on button "Save" (#save)',
    ]);
    expect(describeLiveReport({ ...report, scroll: { x: 0, y: 0 }, hovered: null, focused: null, steps: [], storyFile: null, inBox: null }, null)).toBe(
      "What the live story's page said, which the story's own code could have changed:\n> Nothing.",
    );
  });
});

describe("a note on a live story, for an agent", () => {
  const image = "a".repeat(64);
  const shot = "c".repeat(64);
  const live: LiveNote = {
    side: "current",
    viewport: { width: 400, height: 300 },
    box: { x: 10, y: 20, width: 30, height: 40 },
    capture: { hash: shot, width: 800, height: 600 },
    report: { storyFile: "./src/Button.stories.tsx", scroll: { x: 0, y: 0 }, hovered: BUTTON, focused: null, steps: [], inBox: { elements: [BUTTON], more: 0 } },
  };
  const note: Note = { id: 4, story: "button--primary", batchId: "b", imageHash: image, renderedHash: image, removed: false, box: null, text: "The tooltip covers the label.", at: 1, live };

  test("opens the image it's beside, and what they saw live, at the box they drew", () => {
    const text = textForAgent([note], { folder: "selfie", remote: null });
    expect(text).toContain(`Note 4, on button--primary, image ${image}, written on its live story at 400×300, in the box 30×40 at 10, 20 of it:\nThe tooltip covers the label.`);
    expect(text).toContain(`Open the image it's beside with \`npx selfie.dev image ${image}\`, and what they saw live with \`npx selfie.dev image ${shot} --box 20,40,60,80\`.`);
    expect(text).toContain('> In the box: button "Save" (#save)');
    expect(text).not.toContain("There's no capture");
  });

  test("keeps the box within the capture, or gives none if it's outside", () => {
    const at = (x: number) => textForAgent([{ ...note, live: { ...live, box: { x, y: 0, width: 30, height: 10 } } }], { folder: "selfie", remote: null });
    expect(at(390)).toContain(`image ${shot} --box 780,0,20,20\``);
    expect(at(500)).toContain(`image ${shot}\``);
  });

  test("says when there's no capture, as in the cloud, and when the page said nothing", () => {
    const text = textForAgent([{ ...note, live: { ...live, side: "golden", capture: null, report: null } }], { folder: "diffplug/selfie", remote: "https://app.selfie.dev" });
    expect(text).toContain("written on its golden's live story at 400×300");
    expect(text).toContain(`Open the image it's beside with \`npx selfie.dev image ${image} --remote https://app.selfie.dev\`.`);
    expect(text).toContain("There's no capture of what they saw live.");
    expect(text).toContain("The live story's page said nothing of it.");
    expect(text.match(/npx selfie\.dev image /g)).toHaveLength(1);
  });
});
