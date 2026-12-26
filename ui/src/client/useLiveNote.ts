// A note being written on a live story, as `selfie ui` and the Storybook addon both have it: what it showed and what
// its page said, held from when it's begun until it's done. See docs/specs/feedback.md -> Live notes.
import { useRef, useState } from "react";
import type { BoundingBox, LiveNote } from "../shared/api.ts";
import { liveBoxReportOf, liveStateOf, type LiveState } from "../shared/live-story.ts";
import { askLiveStory, shootLiveStory } from "./askLiveStory.ts";
import type { Capture } from "./capture.ts";

/** `About` is what the caller knows the live story by. */
export interface Noting<About> {
  readonly about: About;
  /** Its capture and what its page said are in, which nothing may show over the story before. */
  readonly ready: boolean;
  readonly shot: (Capture & { readonly url: string }) | null;
  readonly state: LiveState | null;
}

/** `keep` puts a capture in the store, and gives its hash. */
export function useLiveNote<About>(keep: (png: Blob) => Promise<string>) {
  const [noting, setNoting] = useState<Noting<About> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Which note was begun last, so what an earlier one captured is dropped.
  const begun = useRef(0);
  // The capture the store has, so each note on it after the first needs nothing sent.
  const kept = useRef<{ readonly shot: Capture; readonly hash: string } | null>(null);
  const skip = useRef<() => void>(() => undefined);

  const stop = () => {
    begun.current++;
    kept.current = null;
    setProblem(null);
    setNoting((was) => {
      if (was?.shot) URL.revokeObjectURL(was.shot.url);
      return null;
    });
  };

  /**
   * Holds the live story in `frame` as it is, with a capture of `element`, or null for none. It must be called as someone
   * asks, before anything awaits, since a browser asks to capture only then. `captured` is what it's about, as captured.
   */
  const begin = (about: About, frame: HTMLIFrameElement, element: HTMLElement | null, captured: (shot: Capture) => About = () => about) => {
    const mine = ++begun.current;
    const { shot: capturing, said } = shootLiveStory(frame, element);
    const shooting = Promise.race([capturing, new Promise<null>((resolve) => (skip.current = () => resolve(null)))]);
    setNoting({ about, ready: false, shot: null, state: null });
    void shooting
      .then(async (shot) => [shot, await said()] as const)
      .then(([shot, answer]) => {
        if (begun.current !== mine) return;
        setNoting({
          about: shot === null ? about : captured(shot),
          ready: true,
          shot: shot === null ? null : { ...shot, url: URL.createObjectURL(shot.png) },
          state: liveStateOf(answer?.state),
        });
      });
  };

  /** What a note with this box keeps of the story: its capture, now in the store, and what its page said. No `frame` for one that's gone. */
  const record = async (frame: HTMLIFrameElement | null, box: BoundingBox | null): Promise<Pick<LiveNote, "capture" | "report">> => {
    const { shot = null, state = null } = noting ?? {};
    const asking = box === null || frame === null ? null : askLiveStory(frame, { ask: "box", box });
    let capture: LiveNote["capture"] = null;
    if (shot !== null) {
      try {
        const hash = kept.current?.shot === shot ? kept.current.hash : await keep(shot.png);
        kept.current = { shot, hash };
        capture = { hash, width: shot.width, height: shot.height };
      } catch (error) {
        setProblem(`The capture couldn't be kept, so this note has none: ${(error as Error).message}`);
      }
    }
    const inBox = liveBoxReportOf((await asking)?.box);
    return { capture, report: state === null ? null : { ...state, inBox } };
  };

  return {
    noting,
    /** Why a capture couldn't be kept, for the person to read. */
    problem,
    begin,
    stop,
    record,
    /** Goes on without the capture being waited for, as when a browser's question is missed, or never comes. */
    skip: () => skip.current(),
  };
}
