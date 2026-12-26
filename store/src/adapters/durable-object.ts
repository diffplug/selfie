import type { SqlAdapter, SqlRow, SqlStatement } from "../core/index.ts";

/** The part of a Durable Object's storage this uses, stated here so the store needs no Cloudflare types. */
export interface DurableStorageLike {
  readonly sql: {
    exec(sql: string, ...params: unknown[]): { toArray(): unknown[]; readonly rowsRead: number; readonly rowsWritten: number };
    readonly databaseSize: number;
  };
  transactionSync<T>(work: () => T): T;
}

/** What one request did, as Cloudflare bills it. */
export interface SqlUsage {
  readonly rowsRead: number;
  readonly rowsWritten: number;
  /** The whole database's, afterwards. */
  readonly databaseBytes: number;
}

export interface Executed {
  readonly rows: SqlRow[][];
  readonly usage: SqlUsage;
}

/** Inside the object: runs one request's statements as one transaction, as a D1 batch does. */
export function executeInObject(storage: DurableStorageLike, statements: readonly SqlStatement[]): Executed {
  let rowsRead = 0;
  let rowsWritten = 0;
  const rows = storage.transactionSync(() =>
    statements.map(({ sql, params = [] }) => {
      const cursor = storage.sql.exec(sql, ...params);
      // Read to its end first, since it counts rows as they're read.
      const found = cursor.toArray() as SqlRow[];
      rowsRead += cursor.rowsRead;
      rowsWritten += cursor.rowsWritten;
      return found;
    }),
  );
  return { rows, usage: { rowsRead, rowsWritten, databaseBytes: storage.sql.databaseSize } };
}

/** What a project's object answers, by RPC. */
export interface ProjectObjectLike {
  execute(statements: readonly SqlStatement[]): Promise<Executed>;
}

export interface DurableObjectAdapterOptions {
  /** Told what each request that worked did. */
  readonly used?: (usage: SqlUsage) => void;
}

/** Outside it: the SQLite of one project's own Durable Object, as the cloud reaches it. */
export class DurableObjectAdapter implements SqlAdapter {
  readonly #object: () => ProjectObjectLike;
  readonly #used: ((usage: SqlUsage) => void) | undefined;

  /** `object` makes a new stub each time, since one that has thrown may be no use again. */
  constructor(object: () => ProjectObjectLike, { used }: DurableObjectAdapterOptions = {}) {
    this.#object = object;
    this.#used = used;
  }

  async execute(statements: readonly SqlStatement[]): Promise<SqlRow[][]> {
    const { rows, usage } = await this.#ask(statements);
    this.#used?.(usage);
    return rows;
  }

  /** A request already is one. */
  transact(statements: readonly SqlStatement[]): Promise<SqlRow[][]> {
    return this.execute(statements);
  }

  async #ask(statements: readonly SqlStatement[]): Promise<Executed> {
    try {
      return await this.#object().execute(statements);
    } catch (error) {
      // Cloudflare marks what went wrong on the way, as when a release restarts the object, and not a statement's own
      // failure. It may have run all the same, so only what's safe to run twice is sent again, and only once.
      if ((error as { retryable?: unknown }).retryable !== true || !statements.every(({ idempotent }) => idempotent)) throw error;
      return this.#object().execute(statements);
    }
  }
}
