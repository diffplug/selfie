import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from "react";
import type { ApprovedSinceView, SinceBaseView, DecisionKind, DecisionTarget, StoriesView, BatchView, RenderProgress, RenderRow } from "../shared/api.ts";
import { fetchApprovedSince, fetchSinceBase, fetchRenderProgress, fetchStories, fetchBatch, fetchUnchanged, mightPassLater, postRender, postDecision, RequestError } from "./api.ts";
import type { HunkGroup } from "../shared/hunks.ts";
import { useWithApprovals, withApprovals } from "./approving.ts";
import { reuseRows, withDecisionsOf } from "./filter.ts";
import { replacingReads } from "./replacingReads.ts";
import { asRequestError } from "./request-error.ts";
import { toggled } from "./selection.ts";
import { missed, recorded } from "./unrecorded.ts";
import { isApproved } from "selfie-store";

export interface BatchState {
  readonly view: BatchView | null;
  /** Why the batch couldn't be read. */
  readonly loadError: RequestError | null;
  /** Whether a decision is on its way. Why one didn't go through is in `unrecorded.ts`, which every page says. */
  readonly busy: boolean;
  readonly unchanged: readonly RenderRow[] | null;
  /** What's been approved since this batch's base, once it's read. */
  readonly approvedSince: ApprovedSinceView | null;
  /** What this batch changed since its base, approved or not, once it's read, with each decision as `view` last said. */
  readonly sinceBase: SinceBaseView | null;
  /** Why each of those three couldn't be read, until it is. */
  readonly readErrors: { readonly unchanged: RequestError | null; readonly approvedSince: RequestError | null; readonly sinceBase: RequestError | null };
  readonly loadUnchanged: () => void;
  /**
   * True if the server holds the decision, as it does when it kept one whose answer was lost. Each is sent once the
   * one before has its answer, so a decision made while another is on its way waits for it, and none is refused.
   */
  readonly decide: (decision: DecisionKind, targets: readonly DecisionTarget[]) => Promise<boolean>;
}

/** What a read has to say once it settles: its answer, or why there's none. */
export interface Read<T> {
  readonly data: T | null;
  readonly error: RequestError | null;
}

/**
 * Starts `load`, and has `hear` told how it settled unless it's called off first, by what this gives back. A load
 * needn't heed the signal for that, as one from a shared cache doesn't, since whoever asks next wants its answer.
 */
export function loading<T>(load: (signal: AbortSignal) => Promise<T>, hear: (read: Read<T>) => void): () => void {
  const controller = new AbortController();
  const settle = (read: Read<T>) => {
    if (!controller.signal.aborted) hear(read);
  };
  load(controller.signal).then(
    (data) => settle({ data, error: null }),
    (error: unknown) => settle({ data: null, error: asRequestError(error) }),
  );
  return () => controller.abort();
}

const UNREAD: Read<never> = { data: null, error: null };

/**
 * A read a page makes once. `ask` starts it unless it's on its way or has answered, so asking again is how one
 * that failed is tried again, and `retry` asks only for one that did.
 */
export function readOnce<T>(load: (signal: AbortSignal) => Promise<T>, hear: (read: Read<T>) => void) {
  let callOff: (() => void) | null = null;
  let had = false;
  let failed = false;
  const ask = () => {
    if (had || callOff !== null) return;
    callOff = loading(load, (read) => {
      callOff = null;
      had = read.error === null;
      failed = !had;
      hear(read);
    });
  };
  return {
    ask,
    retry: () => {
      if (failed) ask();
    },
    stop: () => {
      callOff?.();
      callOff = null;
    },
  };
}

/**
 * Each batch's last decision sent, which its next one waits for, so each answer is newer than the one before. Here,
 * since a batch's page can go while one's on its way, as moving on to a story of another batch does.
 */
const lastDecisions = new Map<string, Promise<unknown>>();

/**
 * One batch as the server last described it. Every action answers with a new description, and the
 * page reads again whenever it regains focus, since a CLI or another tab may have decided too.
 */
export function useBatch(batchId: string): BatchState {
  const [answered, setAnswered] = useState<BatchView | null>(null);
  const view = useWithApprovals(answered, withApprovals);
  const [loadError, setLoadError] = useState<RequestError | null>(null);
  const [onItsWay, setOnItsWay] = useState(0);
  const [unchanged, setUnchanged] = useState<Read<readonly RenderRow[]>>(UNREAD);
  const [approvedSince, setApprovedSince] = useState<Read<ApprovedSinceView>>(UNREAD);
  const [sinceBaseRead, setSinceBaseRead] = useState<Read<SinceBaseView>>(UNREAD);
  // At most one read is on its way, and a newer read or an action's answer aborts it, so a slow read
  // can't undo either.
  const reading = useRef<AbortController | null>(null);

  const apply = useCallback((next: BatchView) => {
    setAnswered((previous) => (previous === null ? next : { ...next, rows: reuseRows(previous.rows, next.rows) }));
    setLoadError(null);
  }, []);

  /** What the batch is now, or null if it couldn't be read or a newer read or an action's answer replaced this one. */
  const read = useCallback((): Promise<BatchView | null> => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    return fetchBatch(batchId, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return null;
        apply(next);
        return next;
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoadError(asRequestError(error));
        return null;
      },
    );
  }, [batchId, apply]);

  // Once this batch's decisions on their way have their answers, which a page that came back while one was, as
  // going back to a story moving on left does, would otherwise read before, and its answer is the page's that left.
  useEffect(() => {
    let gone = false;
    const onFocus = () =>
      void (lastDecisions.get(batchId) ?? Promise.resolve()).then(() => {
        if (!gone) void read();
      });
    onFocus();
    window.addEventListener("focus", onFocus);
    return () => {
      gone = true;
      window.removeEventListener("focus", onFocus);
      reading.current?.abort();
    };
  }, [batchId, read]);

  // Each read once, since what it says of history seldom changes while someone's here, and nothing's decided by it,
  // the unchanged rows only once something wants them. One that failed is read again whenever the window regains focus.
  const once = useMemo(
    () => ({
      unchanged: readOnce((signal) => fetchUnchanged(batchId, signal), setUnchanged),
      approvedSince: readOnce((signal) => fetchApprovedSince(batchId, signal), setApprovedSince),
      sinceBase: readOnce((signal) => fetchSinceBase(batchId, signal), setSinceBaseRead),
    }),
    [batchId],
  );
  useEffect(() => {
    once.approvedSince.ask();
    once.sinceBase.ask();
    const retry = () => Object.values(once).forEach((read) => read.retry());
    window.addEventListener("focus", retry);
    return () => {
      window.removeEventListener("focus", retry);
      Object.values(once).forEach((read) => read.stop());
    };
  }, [once]);

  // Read once, and kept up to date with decisions from what every action answers, so it costs no reads.
  const sinceBase = useMemo(() => (sinceBaseRead.data === null ? null : { ...sinceBaseRead.data, rows: withDecisionsOf(sinceBaseRead.data.rows, view?.rows ?? []) }), [sinceBaseRead.data, view?.rows]);

  /**
   * Sends a decision, and on a failure reads the batch again, since whatever was refused, the screen may be out of
   * date, which may be why. One whose answer may have been lost after the server acted, which the read finds, is done.
   */
  const send = async (decision: DecisionKind, targets: readonly DecisionTarget[]): Promise<boolean> => {
    const stories = targets.map(({ story }) => story);
    const kept = (now: BatchView) => targets.every((target) => now.rows.some((row) => row.story === target.story && row.imageHash === target.imageHash && isApproved(row) === (decision === "approved")));
    const answer = await postDecision(batchId, decision, targets).then(
      (answer) => {
        reading.current?.abort();
        return answer;
      },
      async (error: unknown) => {
        const now = await read();
        if (now !== null && mightPassLater(error) && kept(now)) return now;
        missed({ batchId, decision, stories, error: asRequestError(error) });
        return null;
      },
    );
    if (answer === null) return false;
    apply(answer);
    recorded(batchId, stories);
    return true;
  };

  return {
    view,
    loadError,
    busy: onItsWay > 0,
    unchanged: unchanged.data,
    approvedSince: approvedSince.data,
    sinceBase,
    readErrors: { unchanged: unchanged.error, approvedSince: approvedSince.error, sinceBase: sinceBaseRead.error },
    loadUnchanged: once.unchanged.ask,
    decide: (decision, targets) => {
      setOnItsWay((count) => count + 1);
      const sent = (lastDecisions.get(batchId) ?? Promise.resolve()).then(() => send(decision, targets)).finally(() => setOnItsWay((count) => count - 1));
      lastDecisions.set(batchId, sent.catch(() => undefined));
      return sent;
    },
  };
}

// How many things on the page hold its keys now, as a note being written does, so no key leaves it unsaved.
let holding = 0;

/** Turns off every page's single-key presses while `hold` is true. */
export function useHoldHotkeys(hold: boolean): void {
  useEffect(() => {
    if (!hold) return;
    holding++;
    return () => void holding--;
  }, [hold]);
}

/** Calls these for single-key presses, unless someone is typing, a dialog has the keyboard, or something holds them. */
export function useHotkeys(keys: Readonly<Record<string, () => void>>): void {
  const current = useRef(keys);
  current.current = keys;
  // As the page commits, so that a key pressed as soon as it's up isn't lost.
  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Never a held key, which would approve one image after another with nobody looking.
      if (holding > 0 || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || event.repeat) return;
      const target = event.target as Element | null;
      // A checkbox takes no typing, and keeping the keys after clicking one is the point of having them.
      if (target?.closest("input:not([type=checkbox]), textarea, select, [contenteditable], [role=dialog], [role=alertdialog]")) return;
      const handler = current.current[event.key];
      if (handler === undefined) return;
      event.preventDefault();
      handler();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

export interface HunkSelection {
  readonly selected: ReadonlySet<number>;
  readonly focused: number | null;
  readonly toggle: (index: number) => void;
  readonly setSelected: (selected: ReadonlySet<number>) => void;
  readonly setFocused: (focused: number) => void;
}

/** Hunks picked out by their place in `groups`, which last only as long as someone stays on `story` and that's its list. */
export function useHunkSelection(story: string, groups: readonly HunkGroup[]): HunkSelection {
  const nothing = () => ({ story, groups, selected: new Set<number>() as ReadonlySet<number>, focused: null as number | null });
  const [held, setState] = useState(nothing);
  // Forgotten on leaving, and not just hidden, so coming back can't bring it back. In this very render, since a
  // place in one list says nothing of another, and a story's list changes with what its image is compared with.
  const state = held.story === story && held.groups === groups ? held : nothing();
  if (state !== held) setState(state);
  return {
    selected: state.selected,
    focused: state.focused,
    // From what's latest, since one click can set both.
    toggle: (index) => setState((latest) => ({ ...latest, selected: toggled(latest.selected, index) })),
    setSelected: (selected) => setState((latest) => ({ ...latest, selected })),
    setFocused: (focused) => setState((latest) => ({ ...latest, focused })),
  };
}

/** The story the rejection window is open on, which closes on leaving `story`, so coming back doesn't open it again. */
export function useRejecting(story: string): readonly [string | null, (story: string | null) => void] {
  const [rejecting, setRejecting] = useState<string | null>(null);
  if (rejecting !== null && rejecting !== story) setRejecting(null);
  return [rejecting, setRejecting];
}

export function useTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} - Selfie`;
  }, [title]);
}

/** Runs once on mount and again when `key` changes, for data a screen fetches for itself. */
export function useFetched<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>): { data: T | null; error: RequestError | null } {
  const [state, setState] = useState<{ key: string | null; data: T | null; error: RequestError | null }>({
    key: null,
    data: null,
    error: null,
  });
  useEffect(() => {
    if (key === null) return;
    return loading(load, (read) => setState({ key, ...read }));
    // `load` is a function of `key`.
  }, [key]);
  return state.key === key ? state : { data: null, error: null };
}

/**
 * Every story of the hosted Storybook, as the server last described them. Read again whenever the
 * page regains focus, or something new is recorded, since an agent records from outside this page.
 */
export function useStories(latestBatchId: string | null, overview: boolean): { readonly view: StoriesView | null; readonly error: RequestError | null; readonly reload: () => Promise<void> } {
  const [view, setView] = useState<StoriesView | null>(null);
  const [error, setError] = useState<RequestError | null>(null);
  // A render waits on a read the session's poll or the window's focus may replace, so a replaced read settles with its replacement.
  const reads = useMemo(
    () =>
      replacingReads(
        fetchStories,
        (next) => {
          // Most reads find nothing new, and that shouldn't redraw a list someone is reading.
          setView((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
          setError(null);
        },
        (failed) => setError(asRequestError(failed)),
      ),
    [],
  );
  const reload = reads.start;
  // A rebuild can finish without recording a batch or bringing the page back into focus.
  // On a story, stop polling as soon as the build is usable again, even on a dirty tree.
  const waiting = view !== null && view.setup !== null && (
    view.setup.staleBuild || (overview && (view.head === null || view.storybookUrl === null || view.stories.length === 0 || view.setup.builtBeforeHead || view.setup.uncommitted.length > 0))
  );
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (!document.hidden && !reads.reading()) void reload();
    }, 2000);
    return () => clearInterval(timer);
  }, [waiting, reads, reload]);
  useEffect(() => {
    const onFocus = () => void reload();
    void reload();
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      reads.abort();
    };
  }, [reads, reload]);
  // Not on first learning it, which says nothing has been recorded since this page read.
  const lastBatch = useRef(latestBatchId);
  useEffect(() => {
    const known = lastBatch.current;
    lastBatch.current = latestBatchId;
    if (known !== latestBatchId) void reload();
  }, [latestBatchId, reload]);
  return { view, error, reload };
}

export interface RenderingState {
  readonly can: boolean;
  /** How many stories are being rendered right now. */
  readonly rendering: number;
  readonly error: RequestError | null;
  readonly clearError: () => void;
  /** The batch it recorded, once every story has been read again so the list has it, or null if it didn't work, which `error` says why. */
  readonly render: (stories: readonly string[]) => Promise<string | null>;
}

/** Asks the server to render stories, and reads every story again once it has. */
export function useRender(can: boolean, reload: () => Promise<void>): RenderingState {
  const [rendering, setRendering] = useState(0);
  const [error, setError] = useState<RequestError | null>(null);
  return {
    can,
    rendering,
    error,
    clearError: useCallback(() => setError(null), []),
    render: async (stories) => {
      setRendering(stories.length);
      setError(null);
      try {
        const { batchId } = await postRender(stories);
        await reload();
        return batchId;
      } catch (failed) {
        const error = asRequestError(failed);
        setError(error);
        // An edit may have made the hosted build stale since the page was read.
        if (error.code === "render-failed") void reload();
        return null;
      } finally {
        setRendering(0);
      }
    },
  };
}

const RENDER_PROGRESS_EVERY_MS = 1_000;

/**
 * While a render runs, how it's going and what time it is, once a second. The time moves whatever
 * the server says, so a slow answer doesn't look stuck, and `POST /api/renders` is what says if the
 * server has gone, so a read that fails is just tried again.
 */
export function useRenderProgress(running: boolean): { readonly progress: RenderProgress | null; readonly now: number } {
  const [progress, setProgress] = useState<RenderProgress | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    let reading = new AbortController();
    const tick = () => {
      setNow(Date.now());
      if (document.hidden) return;
      reading.abort();
      reading = new AbortController();
      fetchRenderProgress(reading.signal).then(
        (answer) => {
          // Nothing yet can mean this read overtook the request that starts the render.
          if (answer.progress !== null) setProgress(answer.progress);
        },
        () => undefined,
      );
    };
    tick();
    const timer = setInterval(tick, RENDER_PROGRESS_EVERY_MS);
    return () => {
      clearInterval(timer);
      reading.abort();
      setProgress(null);
    };
  }, [running]);
  return { progress, now };
}

/** Next and previous move focus through a list of stories' links. */
export function useStoryFocusKeys(): void {
  const moveFocus = (delta: number) => {
    const links = [...document.querySelectorAll<HTMLElement>("[data-story]")];
    if (links.length === 0) return;
    const at = links.indexOf(document.activeElement as HTMLElement);
    links[at === -1 ? 0 : Math.max(0, Math.min(links.length - 1, at + delta))]!.focus();
  };
  useHotkeys({ j: () => moveFocus(1), k: () => moveFocus(-1) });
}

/** Device pixels per CSS pixel, which changes with browser zoom or on moving to another display. */
export function useDevicePixelRatio(): number {
  const [ratio, setRatio] = useState(window.devicePixelRatio);
  useEffect(() => {
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`);
    const update = () => setRatio(window.devicePixelRatio);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [ratio]);
  return ratio;
}
