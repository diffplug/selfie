import { DurableObject } from "cloudflare:workers";
import { executeInObject } from "../../src/adapters/durable-object.ts";
import type { SqlStatement } from "../../src/core/index.ts";

/** One project's database, for the tests. */
export class ProjectObject extends DurableObject {
  execute(statements: readonly SqlStatement[]) {
    return executeInObject(this.ctx.storage, statements);
  }
}

export default { fetch: () => new Response("Not found.", { status: 404 }) };
