// Asking a live story's page what it shows, through Selfie's script in it (`./livePage.ts`).
import { LIVE_STORY_PROTOCOL } from "../shared/live-story.ts";

let asked = 0;

/**
 * Asks a live story's page, through Selfie's script in it, and gives its answer, or null if none comes in time, as
 * from a page Selfie didn't serve. Only its own frame's answer to this very question counts.
 */
export function askLiveStory(frame: HTMLIFrameElement, ask: Readonly<Record<string, unknown>>, ms = 1000): Promise<Readonly<Record<string, unknown>> | null> {
  const page = frame.contentWindow;
  if (page === null) return Promise.resolve(null);
  const origin = new URL(frame.src, window.location.href).origin;
  const id = ++asked;
  return new Promise((resolve) => {
    const done = (answer: Readonly<Record<string, unknown>> | null) => {
      window.removeEventListener("message", listen);
      clearTimeout(timer);
      resolve(answer);
    };
    const listen = (event: MessageEvent) => {
      const answer = event.data as Record<string, unknown> | null;
      if (event.source === page && event.origin === origin && answer?.protocol === LIVE_STORY_PROTOCOL && answer.id === id) done(answer);
    };
    const timer = setTimeout(() => done(null), ms);
    window.addEventListener("message", listen);
    page.postMessage({ protocol: LIVE_STORY_PROTOCOL, id, ...ask }, origin);
  });
}
