// Every batch's Storybook, kept so its stories can still be opened long after the directory has been
// rebuilt. Files are kept gzipped, by the hash of their bytes as built, so built Storybooks that share files share
// bytes, and a file goes from upload to a browser as it's kept. See docs/specs/store.md -> Built Storybooks.
import type { Blobs } from "./blob.ts";
import { gunzip, gzip } from "./gzip.ts";
import { insertHashKeyStatement, lookupHashKeyStatement, missingHashes, type HashTable } from "./hash-keys.ts";
import { assertImageHash, isImageHash, sha256, toHex } from "./image-hash.ts";
import { InputError } from "./input-error.ts";
import type { Sql } from "./sql.ts";
import { uuidBytes } from "./sql-bytes.ts";
import type { Usage } from "./usage.ts";

export const CREATE_BUILT_STORYBOOK_TABLES: readonly string[] = [
  // A row says every file is kept, since it's written last. Its key works as an image's does.
  `CREATE TABLE IF NOT EXISTS built_storybooks (
  key INTEGER PRIMARY KEY,
  hash BLOB NOT NULL CHECK (length(hash) = 32)
) STRICT`,
  // A row says a file's bytes are kept, since it's written after them, so nothing asks blob storage which files are here.
  `CREATE TABLE IF NOT EXISTS built_storybook_files (
  key INTEGER PRIMARY KEY,
  hash BLOB NOT NULL CHECK (length(hash) = 32)
) STRICT`,
];

/** A built Storybook's files by their path in it. Written last and whole, so that having one means having them all. */
type StorybookManifest = Readonly<Record<string, string>>;

// A page load reads a built Storybook's manifest once per file, and a person looks at a few builds at a time.
const MANIFESTS_HELD = 8;

const fileBlobKey = (fileHash: string) => `built-storybook-files-gzip/${fileHash}`;
const manifestBlobKey = (build: string) => `built-storybooks/${build}`;

/** One file of a built Storybook: where it is in the built Storybook, and what `putFile` said its bytes are, as built. */
export interface BuiltStorybookFile {
  readonly path: string;
  readonly fileHash: string;
}

export class BuiltStorybooks {
  readonly #sql: Sql;
  readonly #blob: Blobs;
  readonly #usage: Usage | undefined;
  readonly #manifests = new Map<string, StorybookManifest>();

  /** Given a `usage`, it counts what it receives. */
  constructor({ sql, blob, usage }: { readonly sql: Sql; readonly blob: Blobs; readonly usage?: Usage | undefined }) {
    this.#sql = sql;
    this.#blob = blob;
    this.#usage = usage;
  }

  /** Writes the row that says these bytes are kept, and counts them if it's new. */
  async #insert(table: HashTable, hash: string, bytes: number): Promise<void> {
    await this.#sql.batch([...(this.#usage === undefined ? [] : [this.#usage.fileStatement(table, hash, bytes)]), insertHashKeyStatement(table, hash)]);
  }

  /** Whether every file of this built Storybook is here, from the table alone. Never true of one that's only partly written. */
  async has(build: string): Promise<boolean> {
    assertImageHash(build);
    const [row] = await this.#sql.run(lookupHashKeyStatement("built_storybooks", build));
    return row?.key != null;
  }

  /** Keeps a file, gzipped, if it isn't here already, and says what to call it: the hash of its bytes as built. */
  async putFile(bytes: Uint8Array): Promise<string> {
    const fileHash = toHex(await sha256(bytes as Uint8Array<ArrayBuffer>));
    if ((await this.missingFiles([fileHash])).length === 0) return fileHash;
    const key = fileBlobKey(fileHash);
    // Bytes with no row are still this file's, so they aren't gzipped and written again.
    if (!(await this.#blob.has(key))) await this.#blob.put(key, await gzip(bytes));
    await this.#sql.run(insertHashKeyStatement("built_storybook_files", fileHash));
    return fileHash;
  }

  /**
   * Keeps a file already gzipped, as it came, under the hash `hashOf` finds of what it holds, and says what that is.
   * A caller gives the hashing, since this package runs in a browser too, and can't hash a stream there: see
   * `docs/specs/sync.md` -> What a store takes.
   */
  async putGzippedFile(gzipped: Uint8Array, hashOf: (gzipped: Uint8Array) => Promise<string>): Promise<string> {
    const fileHash = await hashOf(gzipped);
    assertImageHash(fileHash);
    // Bytes before the row that says they're here, as an image's are.
    await this.#blob.put(fileBlobKey(fileHash), gzipped);
    await this.#insert("built_storybook_files", fileHash, gzipped.length);
    return fileHash;
  }

  /**
   * Those of these file hashes that aren't kept here, each once, in the order given, for a sender deciding what to
   * upload. From the table alone, as `ReceivingStore.missingImages` is, since blob storage answers for one key at a time.
   */
  async missingFiles(fileHashes: readonly string[]): Promise<readonly string[]> {
    for (const fileHash of fileHashes) assertImageHash(fileHash);
    return missingHashes(this.#sql, "built_storybook_files", fileHashes);
  }

  /** Each file of a kept built Storybook, or null if it isn't kept. */
  async filesOf(build: string): Promise<readonly BuiltStorybookFile[] | null> {
    assertImageHash(build);
    const manifest = await this.#manifest(build);
    return manifest === null ? null : Object.entries(manifest).map(([path, fileHash]) => ({ path, fileHash }));
  }

  /** Says which files make up a built Storybook, once all their bytes are here. The first answer stays. */
  async putStorybook(build: string, files: readonly BuiltStorybookFile[]): Promise<void> {
    if (await this.has(build)) return;
    const manifest: StorybookManifest = Object.fromEntries(files.map(({ path, fileHash }) => [path, fileHash]));
    const bytes = new TextEncoder().encode(JSON.stringify(manifest));
    // Left by a crash before the row, it's still this build's first answer.
    if (!(await this.#blob.has(manifestBlobKey(build)))) await this.#blob.put(manifestBlobKey(build), bytes);
    await this.#insert("built_storybooks", build, bytes.length);
  }

  /**
   * A file of a kept built Storybook, gzipped, as it's kept, or null if there's no such build or file. A path is only
   * ever looked up whole, and never reaches a file system, so nothing in one can climb out of the built Storybook.
   */
  async readGzippedFile(build: string, path: string): Promise<Uint8Array | null> {
    if (!isImageHash(build)) return null;
    const manifest = await this.#manifest(build);
    if (manifest === null || !Object.hasOwn(manifest, path)) return null;
    return this.#blob.get(fileBlobKey(manifest[path]!));
  }

  /** As `readGzippedFile`, decompressed, for a caller that reads what's in it. */
  async readFile(build: string, path: string): Promise<Uint8Array | null> {
    const gzipped = await this.readGzippedFile(build, path);
    return gzipped === null ? null : gunzip(gzipped);
  }

  async #manifest(build: string): Promise<StorybookManifest | null> {
    const held = this.#manifests.get(build);
    if (held !== undefined) return held;
    const bytes = await this.#blob.get(manifestBlobKey(build));
    if (bytes === null) return null;
    const manifest = JSON.parse(new TextDecoder().decode(bytes)) as StorybookManifest;
    if (this.#manifests.size >= MANIFESTS_HELD) this.#manifests.clear();
    this.#manifests.set(build, manifest);
    return manifest;
  }

  /** Says which kept built Storybook rendered a batch. Refuses a batch or a built Storybook this store doesn't hold. */
  async recordBatchStorybook(batchId: string, build: string): Promise<void> {
    assertImageHash(build);
    const lookup = lookupHashKeyStatement("built_storybooks", build);
    const rows = await this.#sql.run({
      sql: `UPDATE render_batches SET storybook_key = found.key FROM (${lookup.sql}) found
WHERE render_batches.id = ${uuidBytes("?3")} AND found.key IS NOT NULL RETURNING 1`,
      params: [...lookup.params, batchId],
      idempotent: true,
    });
    if (rows.length === 0) throw new InputError(`This store doesn't hold both batch ${batchId} and built Storybook ${build}`);
  }

  /** The kept built Storybook that rendered a batch, if there is one. */
  async storybookOfBatch(batchId: string): Promise<string | null> {
    const [row] = await this.#sql.run({
      sql: `SELECT lower(hex(s.hash)) AS hash FROM render_batches r JOIN built_storybooks s ON s.key = r.storybook_key WHERE r.id = ${uuidBytes("?1")}`,
      params: [batchId],
      idempotent: true,
    });
    return (row?.hash as string | undefined) ?? null;
  }
}
