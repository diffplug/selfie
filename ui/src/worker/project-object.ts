import { DurableObject } from "cloudflare:workers";
import type { SqlStatement } from "selfie-store";
import { executeInObject } from "selfie-store/adapters/durable-object";

/** One project's own database, in the object named by its repository's numeric ID: docs/specs/store.md -> Durable Object adapter. */
export class ProjectObject extends DurableObject {
  /** Another each time the object starts, which is when a rewind it was told of happens. */
  readonly #run = crypto.randomUUID();

  execute(statements: readonly SqlStatement[]) {
    return executeInObject(this.ctx.storage, statements);
  }

  run() {
    return this.#run;
  }

  /** The next time this starts, its database is as it was then: at a time, or at a bookmark an earlier rewind gave. Gives the bookmark that undoes it. */
  async rewindWhenRestarted(to: number | string): Promise<string> {
    const { storage } = this.ctx;
    return storage.onNextSessionRestoreBookmark(typeof to === "string" ? to : await storage.getBookmarkForTime(to));
  }

  /** Fails, along with whatever else is being asked of it. */
  restart(): void {
    this.ctx.abort("Restarted to rewind its database");
  }
}
