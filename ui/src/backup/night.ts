// One night's copies: the registry, and every project in it. See docs/specs/cloud.md -> Nightly copies.
import { COPY_FORMAT } from "./copy.ts";

/** How many projects are copied at once, each of which holds a part of its file in memory. */
const AT_ONCE = 3;
const TRIES = 5;
const AGAIN_MS = 30 * 1000;
/** Cloudflare stops a scheduled run after 15 minutes, so by then it has to have said how it went. */
const DEADLINE_MS = 13 * 60 * 1000;

export interface Night {
  /** The registry's rows, each with a numeric `id`, whole. */
  readonly registry: () => Promise<readonly (Readonly<Record<string, unknown>> & { readonly id: string })[]>;
  /** One project's database, as `copyOf` writes it. */
  readonly project: (id: string) => Promise<ReadableStream<Uint8Array>>;
  readonly keep: (name: string, contents: ReadableStream<Uint8Array>) => Promise<number>;
  /** Told once, however it went, unless the registry couldn't be read or kept. */
  readonly done: (night: { day: string; projects: number; failed: number }) => Promise<void>;
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "unknown");
const gzipped = (stream: ReadableStream<Uint8Array>) => stream.pipeThrough(new CompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>);

export async function copyEverything({ registry, project, keep, done, now = Date.now, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }: Night): Promise<void> {
  const started = now();
  const day = new Date(started).toISOString().slice(0, 10);
  const rows = await registry();
  const listed = [{ format: COPY_FORMAT, of: "registry", at: new Date(started).toISOString() }, ...rows, { rows: rows.length }];
  await keep(`registry/${day}.jsonl.gz`, gzipped(new Blob([listed.map((line) => `${JSON.stringify(line)}\n`).join("")]).stream()));

  let failed = 0;
  const left = [...rows];
  const copy = async (id: string) => {
    for (let tries = 1; ; tries++) {
      try {
        if (now() - started > DEADLINE_MS) throw new Error("There was no time left for it");
        // Read again from the start, since one that was written to meanwhile isn't one moment's.
        await keep(`projects/${id}/${day}.jsonl.gz`, gzipped(await project(id)));
        return;
      } catch (error) {
        console.error(`Project ${id} wasn't copied, try ${tries}: ${messageOf(error)}`);
        if (tries === TRIES || now() - started + AGAIN_MS > DEADLINE_MS) {
          failed++;
          return;
        }
        await wait(AGAIN_MS);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let next = left.shift(); next !== undefined; next = left.shift()) await copy(next.id);
  }));
  await done({ day, projects: rows.length, failed });
}
