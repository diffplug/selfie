// The Worker that copies every registered project's database to Backblaze each night. It serves nothing, and it alone
// holds the key that adds files there. See docs/specs/cloud.md -> Nightly copies.
import { queryDatabase } from "pgstencil/postgres";
import { b2 } from "./b2.ts";
import { copyEverything } from "./night.ts";

interface Env {
  /** `selfie-app`'s own objects. */
  readonly PROJECTS: { getByName(name: string): { copy(id: string): Promise<ReadableStream<Uint8Array>> } };
  readonly HYPERDRIVE: { readonly connectionString: string };
  readonly B2_BUCKET_ID: string;
  /** A key that can add files to that one bucket, and see whether they're locked, and nothing else. */
  readonly B2_KEY_ID: string;
  readonly B2_KEY: string;
}

export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    const url = env.HYPERDRIVE.connectionString;
    const kept = b2({ keyId: env.B2_KEY_ID, key: env.B2_KEY, bucketId: env.B2_BUCKET_ID });
    await copyEverything({
      registry: () => queryDatabase<{ id: string }>(url, "SELECT projects.*, id::text, added_by::text, renders_per_month::text, files_per_month::text, stored_bytes::text, file_bytes::text FROM projects ORDER BY projects.id"),
      project: (id) => env.PROJECTS.getByName(id).copy(id),
      keep: kept.put,
      done: async ({ day, projects, failed }) => {
        await queryDatabase(
          url,
          `INSERT INTO nightly_copies (day, projects, failed) VALUES ($1, $2, $3)
           ON CONFLICT (day) DO UPDATE SET projects = excluded.projects, failed = excluded.failed, finished_at = now()`,
          [day, projects, failed],
        );
      },
    });
  },
};
