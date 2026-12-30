import { DurableObject } from "cloudflare:workers";
import type { SqlStatement } from "selfie-store";
import { executeInObject } from "selfie-store/adapters/durable-object";
import { copyOf } from "../backup/copy.ts";

/** One project's own database, in the object named by its repository's numeric ID: docs/specs/store.md -> Durable Object adapter. */
export class ProjectObject extends DurableObject {
  /** Another each time the object starts, which is when a rewind it was told of happens. */
  readonly #run = crypto.randomUUID();

  /** How many requests have written since it started. */
  #writes = 0;

  execute(statements: readonly SqlStatement[]) {
    const executed = executeInObject(this.ctx.storage, statements);
    if (executed.usage.rowsWritten > 0) this.#writes++;
    return executed;
  }

  /** The whole database, to be kept somewhere else: docs/specs/cloud.md -> Nightly copies. */
  copy(id: string): ReadableStream<Uint8Array> {
    return copyOf(this.ctx.storage, { of: `project ${id}`, at: new Date().toISOString() }, () => this.#writes);
  }

  /** Leaves it with nothing, as if it had never been made, but for what Cloudflare can take it back to for 30 days: docs/specs/cloud.md -> Deleting a project. */
  async erase(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  run() {
    return this.#run;
  }

  /** The next time this starts, its database is as it was then: at a time, or at a bookmark an earlier rewind gave. Gives the bookmark that undoes it, and which run was told, since only a later one is rewound. */
  async rewindWhenRestarted(to: number | string): Promise<{ undo: string; run: string }> {
    const { storage } = this.ctx;
    const undo = await storage.onNextSessionRestoreBookmark(typeof to === "string" ? to : await storage.getBookmarkForTime(to));
    return { undo, run: this.#run };
  }

  /** Fails, along with whatever else is being asked of it. */
  restart(): void {
    this.ctx.abort("Restarted to rewind its database");
  }
}
