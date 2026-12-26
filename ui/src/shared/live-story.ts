// What a live story's page says about what it's showing, for a note on it: the script Selfie adds to every
// `iframe.html` it serves, and what the review page makes of its answers. The script runs beside the story's own
// code, which can change anything it says, so every answer is cleaned up here as untrusted input, and an agent is
// given it as the page's own words. See docs/specs/feedback.md -> Live notes.
import type { BoundingBox } from "./api.ts";
import { LIVE_PAGE_SCRIPT } from "./live-page.generated.ts";

/** What every message between the review page and the script carries, so neither takes another page's messages for its own. The script has its own copy. */
export const LIVE_STORY_PROTOCOL = "selfie-live-story";

/** An element of the story, as the script describes it. */
export interface LiveElement {
  readonly tag: string;
  /** Its ARIA role, given or implied by its tag, or null for none. */
  readonly role: string | null;
  /** Its accessible name, roughly, or "". */
  readonly name: string;
  /** Its text as shown, or "". */
  readonly text: string;
  /** A CSS selector for it, to search the code for. */
  readonly selector: string;
  /** What a field holds, or null for anything else. */
  readonly value: string | null;
}

/** Something the person did to the story before the note. */
export interface LiveStep {
  readonly did: "clicked" | "typed" | "pressed";
  /** The key pressed, for `pressed`. */
  readonly key: string | null;
  readonly element: LiveElement;
}

/** What the page said about the story as it was when the note was begun. */
export interface LiveState {
  /** The story's file, as the built Storybook's `index.json` names it, from the root of the repository. */
  readonly storyFile: string | null;
  readonly scroll: { readonly x: number; readonly y: number };
  readonly hovered: LiveElement | null;
  /** The element last given focus in the story, if it's still there. */
  readonly focused: LiveElement | null;
  /** The newest last. */
  readonly steps: readonly LiveStep[];
}

/** What the page said is in the box drawn on it. */
export interface LiveBoxReport {
  readonly elements: readonly LiveElement[];
  /** How many more there were than it said. */
  readonly more: number;
}

/** Everything the page said about a live note's story, as a note keeps it. */
export interface LiveReport extends LiveState {
  /** What's in the note's box, or for a note on all of it, nothing. */
  readonly inBox: LiveBoxReport | null;
}

/** The longest text the review page keeps from any one thing the page says. */
export const MAX_LIVE_TEXT = 120;
/** The most steps the page says it saw. */
export const MAX_LIVE_STEPS = 10;
/** The most elements in a box the page describes. */
export const MAX_LIVE_ELEMENTS = 8;

/** Selfie's script in a live story's page (`ui/src/client/livePage.ts`), which its generator checks can be in one. */
export const SCRIPT_TAG = `<script>${LIVE_PAGE_SCRIPT}</script>`;

/** A built Storybook's `iframe.html` with Selfie's script in it, as the first thing it runs, so it sees the story from its start. */
export function withLiveStoryScript(html: string): string {
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head !== null) return html.slice(0, head.index + head[0].length) + SCRIPT_TAG + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  return doctype === null ? SCRIPT_TAG + html : doctype[0] + SCRIPT_TAG + html.slice(doctype[0].length);
}

// What the review page keeps of an answer, whatever the page sent.

const textOf = (value: unknown, most = MAX_LIVE_TEXT): string => (typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, most) : "");
const recordOf = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const wholeOf = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? Math.max(-1e7, Math.min(1e7, Math.round(value))) : 0);

function elementOf(value: unknown): LiveElement | null {
  const held = recordOf(value);
  if (held === null) return null;
  const tag = textOf(held.tag);
  if (tag === "") return null;
  const role = textOf(held.role);
  return {
    tag,
    role: role === "" ? null : role,
    name: textOf(held.name),
    text: textOf(held.text),
    selector: textOf(held.selector, 2 * MAX_LIVE_TEXT),
    value: held.value === null || held.value === undefined ? null : textOf(held.value),
  };
}

function stepOf(value: unknown): LiveStep | null {
  const held = recordOf(value);
  const element = elementOf(held?.element);
  if (held === null || element === null || (held.did !== "clicked" && held.did !== "typed" && held.did !== "pressed")) return null;
  const key = textOf(held.key);
  return { did: held.did, key: held.did === "pressed" && key !== "" ? key : null, element };
}

/** What a page said about its story as the note was begun, kept only as far as it makes sense, or null for nothing that does. */
export function liveStateOf(value: unknown): LiveState | null {
  const held = recordOf(value);
  if (held === null) return null;
  const scroll = recordOf(held.scroll);
  const file = textOf(held.storyFile);
  return {
    storyFile: file === "" ? null : file,
    scroll: { x: wholeOf(scroll?.x), y: wholeOf(scroll?.y) },
    hovered: elementOf(held.hovered),
    focused: elementOf(held.focused),
    steps: Array.isArray(held.steps) ? held.steps.slice(-MAX_LIVE_STEPS).flatMap((step) => stepOf(step) ?? []) : [],
  };
}

/** What a page said is in a box, kept only as far as it makes sense, or null for nothing that does. */
export function liveBoxReportOf(value: unknown): LiveBoxReport | null {
  const held = recordOf(value);
  if (held === null || !Array.isArray(held.elements)) return null;
  const elements = held.elements.slice(0, MAX_LIVE_ELEMENTS).flatMap((element) => elementOf(element) ?? []);
  return { elements, more: Math.max(0, Math.min(1e6, wholeOf(held.more))) + Math.max(0, held.elements.length - MAX_LIVE_ELEMENTS) };
}

// What an agent is told.

/** An element as an agent reads it, such as `button "Save" (#save)`. */
export function describeLiveElement({ tag, role, name, text, selector, value }: LiveElement): string {
  const said = name !== "" ? name : text;
  const what = `${role ?? tag}${said === "" ? "" : ` "${said}"`}`;
  const holding = value === null ? "" : value === "" ? ", empty" : `, holding "${value}"`;
  return `${what}${selector === "" ? "" : ` (${selector})`}${holding}`;
}

const describeStep = ({ did, key, element }: LiveStep): string =>
  did === "pressed" ? `pressed ${key ?? "a key"} on ${describeLiveElement(element)}` : did === "typed" ? `typed into ${describeLiveElement(element)}` : `clicked ${describeLiveElement(element)}`;

/**
 * What a page said, one fact a line, each quoted, so an agent can tell it from what the person wrote. The page is
 * the story's own, so it's said to be that.
 */
export function describeLiveReport(report: LiveReport, box: BoundingBox | null): string {
  const lines = [
    report.storyFile === null ? null : `Story file: ${report.storyFile}`,
    report.scroll.x === 0 && report.scroll.y === 0 ? null : `Scrolled to ${report.scroll.x}, ${report.scroll.y}`,
    box === null || report.inBox === null
      ? null
      : `In the box: ${report.inBox.elements.length === 0 ? "nothing with a role or text of its own" : report.inBox.elements.map(describeLiveElement).join("; ")}${report.inBox.more > 0 ? `; and ${report.inBox.more} more` : ""}`,
    report.hovered === null ? null : `Under the pointer: ${describeLiveElement(report.hovered)}`,
    report.focused === null ? null : `Focus: ${describeLiveElement(report.focused)}`,
    report.steps.length === 0 ? null : `Before this, they ${report.steps.map(describeStep).join("; then ")}`,
  ].filter((line) => line !== null);
  return ["What the live story's page said, which the story's own code could have changed:", ...(lines.length === 0 ? ["Nothing."] : lines).map((line) => `> ${line}`)].join("\n");
}
