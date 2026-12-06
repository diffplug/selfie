// What a page keeps between visits, and the folder it's on. In the cloud, this browser's localStorage, since nothing
// there keeps a page's things yet. On someone's own machine, the local server's file for the folder, since each run of
// `selfie ui` is on a port of its own, and a browser keeps storage per origin. See docs/specs/ui.md -> Kept.
import { useSyncExternalStore } from "react";
import type { SessionView } from "../shared/api.ts";
import { fetchSession, putKept, RequestError } from "./api.ts";
import { BASE, isHosted } from "./base.ts";

export type Session = Omit<SessionView, "kept">;

/** How often to look for what another tab, or an agent's render, did, since nothing tells this page. */
const SESSION_READ_MS = 2_000;

const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

interface Backend {
  get(key: string): string | null;
  /**
   * Null if it was kept, or why not, and the page has it either way, for as long as the page lasts. Null as the value
   * forgets the key.
   */
  set(key: string, value: string | null): Promise<RequestError | null>;
  /** Reads what's kept before the page first draws, so nothing kept flickers in, and goes on reading it. */
  start(): Promise<void>;
}

const STORAGE_REFUSED = new RequestError("storage-refused", "This browser wouldn't keep that. Is storage blocked, or is this a private window?");

// What this browser refused, which the page has until the browser takes a later change of the same key.
const refused = new Map<string, string | null>();

/** In the cloud: this browser's, which says when another tab changes something. */
const browser: Backend = {
  get(key) {
    const held = refused.get(key);
    if (held !== undefined) return held;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  async set(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      refused.delete(key);
    } catch {
      refused.set(key, value);
    }
    changed();
    return refused.has(key) ? STORAGE_REFUSED : null;
  },
  async start() {
    window.addEventListener("storage", changed);
  },
};

let session: Session = { folder: isHosted ? BASE.slice(1) : "", latestBatchId: null };
let values = new Map<string, string>();
// Whether the page has a server to keep things, which a story in Storybook hasn't, so it keeps them in memory.
let started = false;
// The keys whose last change the server didn't take, which stay as the page has them, whatever the server holds.
const unkept = new Set<string>();
// Each write counts as it starts and as it settles, and none may be on its way, so a read that overlaps one can't put
// back what the server had before it.
let writes = 0;
let pending = 0;
let reading = false;

async function read(): Promise<void> {
  const before = writes;
  reading = true;
  try {
    const next = await fetchSession();
    if (writes !== before || pending > 0) return;
    const held = new Map(Object.entries(next.kept));
    for (const key of unkept) {
      const here = values.get(key);
      if (here === undefined) held.delete(key);
      else held.set(key, here);
    }
    const same = next.folder === session.folder && next.latestBatchId === session.latestBatchId && values.size === held.size && [...held].every(([key, value]) => values.get(key) === value);
    if (same) return;
    values = held;
    session = { folder: next.folder, latestBatchId: next.latestBatchId };
    changed();
  } finally {
    reading = false;
  }
}

/** On someone's own machine: the local server's, read again every so often, since another tab may have changed it. */
const server: Backend = {
  get: (key) => values.get(key) ?? null,
  async set(key, value) {
    writes++;
    if (value === null) values.delete(key);
    else values.set(key, value);
    changed();
    if (!started) return null;
    pending++;
    try {
      await putKept(key, value);
      // A later change of this key, on its way or refused, says for itself whether it's kept.
      if ((values.get(key) ?? null) === value) unkept.delete(key);
      return null;
    } catch (failure) {
      unkept.add(key);
      return failure instanceof RequestError ? failure : new RequestError("unexpected", (failure as Error).message);
    } finally {
      pending--;
      writes++;
    }
  },
  async start() {
    started = true;
    // A missed read is made up by the next, and a change says for itself if the server is gone. Nobody's looking at a
    // hidden page, and coming back to it reads at once.
    const again = () => {
      if (!document.hidden && !reading) void read().catch(() => undefined);
    };
    setInterval(again, SESSION_READ_MS);
    window.addEventListener("focus", again);
    await read().catch(() => undefined);
  },
};

const backend = isHosted ? browser : server;

export const kept = { get: backend.get, set: backend.set };
export const startKeeping = backend.start;

/** A kept value, kept in step with whatever changes it here or in another tab, or null with no key yet. */
export const useKept = (key: string | null): string | null => useSyncExternalStore(subscribe, () => (key === null ? null : backend.get(key)));

/** The folder this page is on, and the newest batch recorded there. */
export const useSession = (): Session => useSyncExternalStore(subscribe, () => session);
