import { DurableObject } from "cloudflare:workers";
import type { SqlStatement } from "selfie-store";
import { executeInObject } from "selfie-store/adapters/durable-object";

/** One project's own database, in the object named by its repository's numeric ID: docs/specs/store.md -> Durable Object adapter. */
export class ProjectObject extends DurableObject {
  execute(statements: readonly SqlStatement[]) {
    return executeInObject(this.ctx.storage, statements);
  }
}
