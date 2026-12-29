// Taking one project's database back to an earlier moment. See docs/specs/cloud.md -> Rewinding a project.
import { Sql } from "selfie-store";
import { DurableObjectAdapter, type ProjectObjectLike } from "selfie-store/adapters/durable-object";
import { initRegisteredSchema } from "./limits.ts";

/** How far back Cloudflare keeps an object's history. */
export const REWIND_MS = 30 * 24 * 60 * 60 * 1000;
/** How many times the object is asked to restart, or asked for anything once it's restarting. */
const TRIES = 5;

/** What a project's object answers, by RPC. */
export interface RewindableObject extends ProjectObjectLike {
  run(): Promise<string>;
  rewindWhenRestarted(to: number | string): Promise<{ readonly undo: string; readonly run: string }>;
  restart(): Promise<void>;
}

/** How much a database holds, and nothing of what. */
export interface Held {
  readonly batches: number;
  readonly renders: number;
  readonly decisions: number;
}

export interface Rewound {
  /** The bookmark that takes it back to just before this. */
  readonly undo: string;
  /** Null if it couldn't be read, which may be why it's being taken back. */
  readonly before: Held | null;
  /** Null if it couldn't be read, or brought to this release's schema. */
  readonly after: Held | null;
  /** What didn't finish, in words of our own. The error behind it goes to `failed` alone. */
  readonly problem: string | null;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `object` makes a new stub each time, since one that has thrown may be no use again. `begun` is told the bookmark that
 * undoes this before anything changes, so it's never lost with the answer. `failed` is told the error behind a
 * `problem`, for the log, and gives the code it's logged under.
 */
export async function rewind(object: () => RewindableObject, to: number | string, begun: (undo: string) => void, failed: (error: unknown) => string, wait: (ms: number) => Promise<void> = pause): Promise<Rewound> {
  const sql = new Sql(new DurableObjectAdapter(object));
  const held = async (): Promise<Held> => {
    const [row] = await sql.run({
      sql: "SELECT (SELECT count(*) FROM render_batches) AS batches, (SELECT count(*) FROM renders) AS renders, (SELECT count(*) FROM decisions) AS decisions",
      idempotent: true,
    });
    return row as unknown as Held;
  };
  const before = await held().catch(() => null);
  // From the run that was told, since one asked before it may have ended in between, as when a release restarts it.
  const { undo, run } = await object().rewindWhenRestarted(to);
  begun(undo);
  try {
    // Restarting fails the very request that asks for it, as losing that request would, so only another run says that it happened.
    for (let tries = 1; ; tries++) {
      await object().restart().catch(() => undefined);
      const now = await object().run().catch(() => run);
      if (now !== run) break;
      if (tries === TRIES) return { undo, before, after: null, problem: `It didn't restart, and rewinds whenever it next does. Error code: ${failed(new Error("It didn't restart"))}` };
      await wait(100 * 2 ** tries);
    }
    // Running Workers already hold that its schema is this release's, and it may have been an earlier one's then.
    await initRegisteredSchema(sql);
    return { undo, before, after: await held(), problem: null };
  } catch (error) {
    return { undo, before, after: null, problem: `It restarted, but its database couldn't be brought to this release's schema and read. Error code: ${failed(error)}` };
  }
}
