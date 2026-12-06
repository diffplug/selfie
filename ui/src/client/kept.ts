// What a page keeps between visits, and the folder it's on. In the cloud, this browser's localStorage, since nothing
// there keeps a page's things yet. On someone's own machine, the local server's store, which every run of `selfie ui`
// shares as a browser's origin would, since each is on a port of its own, and a browser keeps storage per origin. See
// docs/specs/ui.md -> Kept.
import { useSyncExternalStore } from "react";
import type { SessionView } from "../shared/api.ts";
import { fetchSession, putKept, RequestError } from "./api.ts";
import { BASE, isHosted } from "./base.ts";
import { asRequestError } from "./request-error.ts";

export type Session = Omit<SessionView, "kept" | "version">;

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

/**
 * A change of a kept value, from what's there now to what it's to be, null for nothing. Must give the same answer for
 * the same value, and the same again when made on its own answer, since one that isn't kept is made again on whatever
 * is, which already has it when the server kept it but its answer was lost.
 */
export type Change = (now: string | null) => string | null;

interface Backend {
  get(key: string): string | null;
  /** Null if it was kept, or why not, and the page has it either way, for as long as the page lasts. */
  change(key: string, change: Change): Promise<RequestError | null>;
  /** Reads what's kept before the page first draws, so nothing kept flickers in, and goes on reading it. */
  start(): Promise<void>;
}

// Each key's changes that weren't kept, oldest first, which the page makes again on whatever is kept, so neither what
// another tab kept nor what this page changed is lost. A later change of the key that's kept carries them all.
const unkept = new Map<string, readonly Change[]>();
const holdUnkept = (key: string, change: Change) => unkept.set(key, [...(unkept.get(key) ?? []), change]);
const replay = (key: string, now: string | null) => (unkept.get(key) ?? []).reduce((value, change) => change(value), now);

const STORAGE_REFUSED = new RequestError("storage-refused", "This browser wouldn't keep that. Is storage blocked, or is this a private window?");

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// What the browser's changes that weren't kept make of what it has, so the page reads the same until either changes.
const replayed = new Map<string, { readonly stored: string | null; readonly value: string | null }>();

/** In the cloud: this browser's, which says when another tab changes something. */
const browser: Backend = {
  get(key) {
    const now = stored(key);
    if (!unkept.has(key)) return now;
    const known = replayed.get(key);
    if (known !== undefined && known.stored === now) return known.value;
    const value = replay(key, now);
    replayed.set(key, { stored: now, value });
    return value;
  },
  async change(key, change) {
    const value = change(browser.get(key));
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      unkept.delete(key);
    } catch {
      holdUnkept(key, change);
    }
    replayed.delete(key);
    changed();
    return unkept.has(key) ? STORAGE_REFUSED : null;
  },
  async start() {
    window.addEventListener("storage", changed);
  },
};

// In the cloud, a page's keys are named for its project by its base, and on someone's own machine by what the server says.
let session: Session = { folder: isHosted ? BASE.slice(1) : "", scope: isHosted ? BASE : "", latestBatchId: null };
let values = new Map<string, string>();
// What the server held at the last read, and its version, which the next read sends, so it's sent again only once it changes.
let lastRead: { readonly version: number; readonly values: Readonly<Record<string, string>> } | null = null;
// Whether the page has a server to keep things, which a story in Storybook hasn't, so it keeps them in memory.
let started = false;
// Whether a read of the server has worked. Until one has, a change isn't sent, since a key's value is sent whole and
// one made on nothing would replace what the server holds.
let seen = false;
// Each write counts as it starts and as it settles, and none may be on its way, so a read that overlaps one can't put
// back what the server had before it.
let writes = 0;
let pending = 0;
let reading: Promise<void> | null = null;
// Each key's last change on its way to the server, settled or not, which the next change of the key waits for, so one
// that's kept carries every change of the key before it.
const sending = new Map<string, Promise<void>>();

async function read(): Promise<void> {
  const before = writes;
  const next = await fetchSession(lastRead?.version ?? null);
  if (writes !== before || pending > 0) return;
  seen = true;
  if (next.kept !== null) lastRead = { version: next.version, values: next.kept };
  const now = new Map(Object.entries(lastRead!.values));
  for (const key of unkept.keys()) {
    const held = now.get(key) ?? null;
    const value = replay(key, held);
    // What the server holds has every change that wasn't, as when it kept one but its answer was lost, so it's kept.
    if (value === held) {
      unkept.delete(key);
      changed();
      continue;
    }
    if (value === null) now.delete(key);
    else now.set(key, value);
  }
  const same =
    next.folder === session.folder && next.scope === session.scope && next.latestBatchId === session.latestBatchId && values.size === now.size && [...now].every(([key, value]) => values.get(key) === value);
  if (same) return;
  values = now;
  session = { folder: next.folder, scope: next.scope, latestBatchId: next.latestBatchId };
  changed();
}

/** The read on its way, or a new one. */
const readOnce = () => (reading ??= read().finally(() => (reading = null)));

/** On someone's own machine: the local server's, read again every so often, since another tab may have changed it. */
const server: Backend = {
  get: (key) => values.get(key) ?? null,
  async change(key, change) {
    const unread = started && !seen ? await readOnce().then(() => null, (failure: unknown) => failure) : null;
    const value = change(server.get(key));
    if (value === null) values.delete(key);
    else values.set(key, value);
    changed();
    if (!started) return null;
    if (!seen) {
      holdUnkept(key, change);
      return unread instanceof RequestError ? unread : new RequestError("unread", "The Selfie server hasn't been read yet, so that wasn't sent.");
    }
    writes++;
    pending++;
    const sent = (sending.get(key) ?? Promise.resolve()).then(() => putKept(key, value));
    const settled = sent.then(
      () => undefined,
      () => undefined,
    );
    sending.set(key, settled);
    try {
      await sent;
      // Every earlier change of the key has settled, and this one carried those that weren't kept.
      unkept.delete(key);
      return null;
    } catch (failure) {
      holdUnkept(key, change);
      return asRequestError(failure);
    } finally {
      if (sending.get(key) === settled) sending.delete(key);
      pending--;
      writes++;
    }
  },
  async start() {
    started = true;
    // A missed read is made up by the next, and a change says for itself if the server is gone. Nobody's looking at a
    // hidden page, and coming back to it reads at once.
    const again = () => {
      if (!document.hidden && reading === null) void readOnce().catch(() => undefined);
    };
    setInterval(again, SESSION_READ_MS);
    window.addEventListener("focus", again);
    await readOnce().catch(() => undefined);
  },
};

const backend = isHosted ? browser : server;

export const kept = { get: backend.get, change: backend.change };
export const startKeeping = backend.start;

/** A kept value, kept in step with whatever changes it here or in another tab, or null with no key yet. */
export const useKept = (key: string | null): string | null => useSyncExternalStore(subscribe, () => (key === null ? null : backend.get(key)));

/** Whether the page has a change of this key the server hasn't been seen to keep, false with no key yet. */
export const useUnkept = (key: string | null): boolean => useSyncExternalStore(subscribe, () => key !== null && unkept.has(key));

/** The folder this page is on, its project's scope, and the newest batch recorded there. */
export const useSession = (): Session => useSyncExternalStore(subscribe, () => session);
