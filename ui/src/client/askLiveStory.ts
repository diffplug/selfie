// Asking a live story's page what it shows, through Selfie's script in it (`./livePage.ts`).
import { LIVE_STORY_PROTOCOL } from "../shared/live-story.ts";
import { captureElement, type Capture } from "./capture.ts";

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

type Answer = Readonly<Record<string, unknown>> | null;

/**
 * A live story as it is: its capture, of `element`, or null for none to be tried, and what its page says it shows, of
 * the same moment. That's as this is called, or if the browser asks someone to allow the capture first, as they do,
 * since the pointer has been elsewhere. `said` is for once `shot` is in, or isn't waited for any longer. The page keeps
 * what was where in the capture, to say what's in a box drawn on it later, since the story goes on meanwhile.
 */
export function shootLiveStory(frame: HTMLIFrameElement, element: HTMLElement | null): { readonly shot: Promise<Capture | null>; readonly said: () => Promise<Answer> } {
  const ask = () => askLiveStory(frame, { ask: "state" });
  let asking = ask();
  let held = false;
  const hold = () => {
    if (held) return;
    held = true;
    void askLiveStory(frame, { ask: "hold" });
  };
  const onAllowed = () => {
    const before = asking;
    asking = ask().then((answer) => answer ?? before);
  };
  const shot = element === null ? Promise.resolve(null) : captureElement(element, { onAllowed, onTaken: hold });
  const said = () => {
    hold();
    return asking;
  };
  return { shot, said };
}
