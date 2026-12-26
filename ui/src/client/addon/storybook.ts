// Storybook's own page, from the outside: its preview frame and its URL, which every version since 7 has, and none of
// its manager's API, which each major version moves. See docs/specs/storybook-addon.md.
import { useSyncExternalStore } from "react";

/** The frame the story runs in, which is of this same origin, or null before Storybook has drawn it. */
export const previewFrame = (): HTMLIFrameElement | null => document.querySelector<HTMLIFrameElement>("iframe#storybook-preview-iframe");

/**
 * The story showing, or a docs page, by its ID: from the frame itself, since the URL around it may be ahead of it, or
 * from that URL when the story has changed the frame's, as one with a router of its own does.
 */
export function currentStory(): string | null {
  try {
    const page = previewFrame()?.contentWindow;
    if (page == null) return null;
    return new URLSearchParams(page.location.search).get("id") ?? /^\/(?:story|docs)\/([^/]+)/.exec(new URLSearchParams(window.location.search).get("path") ?? "")?.[1] ?? null;
  } catch {
    // A composed Storybook's story, which is of another origin.
    return null;
  }
}

/** One of the values Storybook keeps in its URL, `args` or `globals`, or null for none. */
export const urlValue = (name: "args" | "globals"): string | null => new URLSearchParams(window.location.search).get(name) || null;

/** The address of a story here, which going to with `navigate` is enough for Storybook to show. */
export const storyHref = (story: string): string => `?path=${story.endsWith("--docs") ? "/docs/" : "/story/"}${encodeURIComponent(story)}`;

/** Storybook says nothing outside its API when it goes to another story, so it's looked at now and then. */
const LOOK_MS = 300;

export const useCurrentStory = (): string | null =>
  useSyncExternalStore((changed) => {
    const timer = setInterval(changed, LOOK_MS);
    return () => clearInterval(timer);
  }, currentStory);

const TYPING = "input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]:not([contenteditable=false])";

/**
 * Calls this for a press of `key` in Storybook's page or in the story, or a page of this origin the story frames, unless it's typed into something, or the story
 * or Storybook takes it.
 */
export function onKey(key: string, act: () => void): () => void {
  const listen = (event: KeyboardEvent) => {
    if (event.key !== key || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    const target = event.composedPath()[0] as { closest?: (selector: string) => Element | null } | undefined;
    if (target?.closest?.(TYPING)) return;
    // After everyone's had it, since a story's own listener may come after this one.
    setTimeout(() => {
      if (!event.defaultPrevented) act();
    });
  };
  const over = new AbortController();
  const { signal } = over;
  // A page, and each it frames now or later. The frame's own window is new with each page it loads.
  const listenIn = (page: Window | null) => {
    try {
      if (page === null) return;
      page.addEventListener("keydown", listen, { signal });
      page.document.addEventListener("load", onLoad, { capture: true, signal });
      for (const frame of page.document.querySelectorAll("iframe")) listenIn(frame.contentWindow);
    } catch {
      // Another origin's, whose keys are its own.
    }
  };
  const onLoad = (event: Event) => {
    const frame = event.target as Partial<HTMLIFrameElement> | null;
    if (frame?.localName === "iframe") listenIn(frame.contentWindow ?? null);
  };
  listenIn(window);
  return () => over.abort();
}
