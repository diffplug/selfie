// What an agent's told of the notes written in a running Storybook: docs/specs/storybook-addon.md.
import { expect, test } from "vitest";
import type { StorybookNote } from "../src/shared/addon.ts";
import { textForAgent } from "../src/client/addon/notes.ts";
import { isBegin, storyHref } from "../src/client/addon/storybook.ts";

const HASH = "ab".repeat(32);
const note: StorybookNote = {
  id: 1,
  story: "button--primary",
  text: "Too dark",
  at: 1,
  live: {
    viewport: { width: 800, height: 400 },
    box: { x: 10, y: 20, width: 30, height: 40 },
    capture: { hash: HASH, width: 1600, height: 800 },
    report: { storyFile: "./src/Button.stories.tsx", scroll: { x: 0, y: 0 }, hovered: null, focused: null, steps: [], inBox: null },
    args: "size:large",
    globals: null,
  },
};

test("names the story, its Controls, and its file, and opens the capture at its own density", () => {
  const text = textForAgent([note], "app");
  expect(text).toContain("the folder `app`, as 1 note,");
  expect(text).toContain("Note 1, on button--primary at 800×400, in the box");
  expect(text).toContain("Controls were changed: size:large");
  expect(text).toContain(`npx selfie.dev image ${HASH} --box 20,40,60,80`);
  expect(text).toContain("> Story file: ./src/Button.stories.tsx");
});

test("says so where there's no capture and the page said nothing", () => {
  const text = textForAgent([{ ...note, live: { ...note.live, box: null, capture: null, report: null, args: null } }], "app");
  expect(text).toContain("There's no capture of what they saw.");
  expect(text).not.toContain("selfie.dev image");
  expect(text).not.toContain("Controls");
});

test("goes to a story, or a docs page, by Storybook's own address", () => {
  expect(storyHref("button--primary")).toBe("?path=/story/button--primary");
  expect(storyHref("button--docs")).toBe("?path=/docs/button--docs");
});

test("begins a note with Alt+Shift+R, whatever character that types, and never with a plain key", () => {
  const keys = { altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, repeat: false, key: "R", code: "KeyR" };
  expect(isBegin(keys)).toBe(true);
  // Option on a Mac.
  expect(isBegin({ ...keys, key: "‰" })).toBe(true);
  // Another layout, by its letter and not its place.
  expect(isBegin({ ...keys, code: "Semicolon" })).toBe(true);
  expect(isBegin({ ...keys, key: "B" })).toBe(false);
  expect(isBegin({ ...keys, altKey: false })).toBe(false);
  expect(isBegin({ ...keys, shiftKey: false })).toBe(false);
  // AltGr, which types in many layouts.
  expect(isBegin({ ...keys, ctrlKey: true })).toBe(false);
  expect(isBegin({ ...keys, repeat: true })).toBe(false);
});
