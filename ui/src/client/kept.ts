// What a page keeps between visits, and the folder it's on. In the cloud, this browser's localStorage, since nothing
// there keeps a page's things yet. On someone's own machine, the local server's file for the folder, since each run of
// `selfie ui` is on a port of its own, and a browser keeps storage per origin. See docs/specs/ui.md -> Kept.
import { useSyncExternalStore } from "react";
import type { SessionView } from "../shared/api.ts";
import { fetchSession, putKept } from "./api.ts";
import { BASE, isHosted } from "./base.ts";

export type Session = Omit<SessionView, "kept">;

/** How often to look for what another tab, or an agent's render, did, since nothing tells this page. */
const SESSION_READ_MS = 2_000;

const values = new Map<string, string>();
let session: Session = { folder: isHosted ? BASE.slice(1) : "", latestBatchId: null };
// Only once the page has the server's, so a page with none, such as a story in Storybook, keeps things in memory.
let connected = false;
// Each write counts, so a read that started before one can't put back what it changed.
let writes = 0;

const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function get(key: string): string | null {
  if (!isHosted) return values.get(key) ?? null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export const kept = {
  get,
  /** False if it wasn't kept, which leaves it only as long as this page. Null forgets it. */
  async set(key: string, value: string | null): Promise<boolean> {
    if (isHosted) {
      try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      } catch {
        return false;
      }
      changed();
      return true;
    }
    writes++;
    if (value === null) values.delete(key);
    else values.set(key, value);
    changed();
    if (!connected) return true;
    try {
      await putKept(key, value);
      return true;
    } catch {
      return false;
    }
  },
};

/** A kept value, kept in step with whatever changes it here or in another tab. */
export const useKept = (key: string): string | null => useSyncExternalStore(subscribe, () => get(key));

/** The folder this page is on, and the newest batch recorded there. */
export const useSession = (): Session => useSyncExternalStore(subscribe, () => session);

async function read(): Promise<void> {
  const before = writes;
  const next = await fetchSession();
  if (writes !== before) return;
  connected = true;
  values.clear();
  for (const [key, value] of Object.entries(next.kept)) values.set(key, value);
  // A new object only when something's new, which is what redraws a page.
  if (next.folder !== session.folder || next.latestBatchId !== session.latestBatchId) session = { folder: next.folder, latestBatchId: next.latestBatchId };
  changed();
}

/**
 * Reads what's kept before the page first draws, so nothing kept flickers in, and goes on reading it. In the cloud, the
 * browser says when another tab changes something.
 */
export async function startKeeping(): Promise<void> {
  if (isHosted) {
    window.addEventListener("storage", changed);
    return;
  }
  // A missed read is made up by the next, and a change says for itself if the server is gone.
  const again = () => void read().catch(() => undefined);
  setInterval(again, SESSION_READ_MS);
  window.addEventListener("focus", again);
  await read().catch(() => undefined);
}
