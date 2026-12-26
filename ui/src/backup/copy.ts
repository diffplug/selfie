// One database as text, for keeping somewhere else: docs/specs/cloud.md -> Nightly copies. Each line is JSON. The first
// says what it's of. Then each table is a line that names it, with the SQL that makes it, and a line for each row. The
// last says how many rows each table had, so a copy that was cut short is never taken for a whole one.
import type { SqlParam } from "selfie-store";

export const COPY_FORMAT = 1;
/** About how much is read from the database at a time. */
const CHUNK_CHARACTERS = 128 * 1024;

/** The part of a Durable Object's storage this reads. */
export interface ReadableStorageLike {
  readonly sql: { exec(sql: string, ...params: unknown[]): { readonly columnNames: string[]; raw(): IterableIterator<unknown[]>; toArray(): unknown[] } };
}

type Encoded = string | number | null | { readonly blob: string };
interface TableLine {
  readonly table: string;
  readonly columns: readonly string[];
  /** What makes the table, then its indexes. */
  readonly sql: readonly string[];
}

const encode = (value: unknown): Encoded => (value instanceof ArrayBuffer || value instanceof Uint8Array ? { blob: toBase64(value instanceof Uint8Array ? value : new Uint8Array(value)) } : (value as string | number | null));

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

function* lines(storage: ReadableStorageLike, about: Readonly<Record<string, string>>): Generator<string> {
  yield JSON.stringify({ format: COPY_FORMAT, ...about });
  // In the order they were made, so a table is always after those it refers to. Cloudflare and SQLite each keep some of their own.
  const made = storage.sql.exec("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND tbl_name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY rowid").toArray() as { type: string; name: string; tbl_name: string; sql: string }[];
  const counts: Record<string, number> = {};
  for (const { name, sql } of made.filter(({ type }) => type === "table")) {
    const cursor = storage.sql.exec(`SELECT * FROM ${quoted(name)}`);
    yield JSON.stringify({ table: name, columns: cursor.columnNames, sql: [sql, ...made.filter(({ type, tbl_name }) => type !== "table" && tbl_name === name).map((other) => other.sql)] } satisfies TableLine);
    let count = 0;
    for (const row of cursor.raw()) {
      count++;
      yield JSON.stringify(row.map(encode));
    }
    counts[name] = count;
  }
  yield JSON.stringify({ rows: counts });
}

/**
 * The whole database as it is at one moment. It's read as it's taken, so `writes` is asked before each part how many
 * times it's been written, and one that's changed since the start ends in an error, and never as a mix of two moments.
 */
export function copyOf(storage: ReadableStorageLike, about: Readonly<Record<string, string>>, writes: () => number): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let reading: { readonly lines: Generator<string>; readonly writes: number } | null = null;
  return new ReadableStream({
    type: "bytes",
    pull(controller) {
      reading ??= { lines: lines(storage, about), writes: writes() };
      if (writes() !== reading.writes) {
        controller.error(new Error("It was written to while it was being copied"));
        return;
      }
      let text = "";
      while (text.length < CHUNK_CHARACTERS) {
        const { value, done } = reading.lines.next();
        if (done) {
          if (text !== "") controller.enqueue(encoder.encode(text));
          controller.close();
          return;
        }
        text += `${value}\n`;
      }
      controller.enqueue(encoder.encode(text));
    },
  } as UnderlyingByteSource);
}

/** What a copy is loaded into. */
export interface CopyTarget {
  exec(sql: string, params: readonly (SqlParam | null | Uint8Array)[]): void;
}

/** Fills an empty database from a copy, and says how many rows each table has. Throws for one that isn't whole. */
export async function loadCopy(copy: ReadableStream<Uint8Array>, target: CopyTarget): Promise<Readonly<Record<string, number>>> {
  const counts: Record<string, number> = {};
  let insert: { readonly table: string; readonly sql: string } | null = null;
  let indexes: string[] = [];
  let expected: Readonly<Record<string, number>> | null = null;
  let first = true;
  const take = (text: string) => {
    if (expected !== null) throw new Error("This copy goes on after its end");
    const line = JSON.parse(text) as Encoded[] | TableLine | { rows: Record<string, number> } | { format: number };
    if (first) {
      if (!("format" in line) || line.format !== COPY_FORMAT) throw new Error("This isn't a copy this version can read");
      first = false;
    } else if (Array.isArray(line)) {
      if (insert === null) throw new Error("This copy has a row of no table");
      target.exec(insert.sql, line.map((value) => (typeof value === "object" && value !== null ? Uint8Array.from(atob(value.blob), (character) => character.charCodeAt(0)) : value)));
      counts[insert.table]!++;
    } else if ("table" in line) {
      const [table, ...others] = line.sql;
      target.exec(table!, []);
      indexes.push(...others);
      counts[line.table] = 0;
      insert = { table: line.table, sql: `INSERT INTO ${quoted(line.table)} (${line.columns.map(quoted).join(", ")}) VALUES (${line.columns.map(() => "?").join(", ")})` };
    } else if ("rows" in line) expected = line.rows;
  };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let rest = "";
  const reader = copy.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    const parts = (rest + (done ? decoder.decode() : decoder.decode(value, { stream: true }))).split("\n");
    rest = parts.pop()!;
    for (const part of parts) take(part);
    if (done) break;
  }
  if (expected === null || rest !== "") throw new Error("This copy was cut short");
  if (JSON.stringify(expected) !== JSON.stringify(counts)) throw new Error("This copy doesn't have the rows it says it has");
  for (const sql of indexes) target.exec(sql, []);
  return counts;
}
