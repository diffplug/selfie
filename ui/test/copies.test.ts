import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { gunzip, initStoreSchema, Sql, type SqlRow } from "selfie-store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { b2 } from "../src/backup/b2.ts";
import { copyOf, loadCopy, type ReadableStorageLike } from "../src/backup/copy.ts";
import { copyEverything, type Night } from "../src/backup/night.ts";

afterEach(() => void vi.restoreAllMocks());

const DAY = 24 * 60 * 60 * 1000;
const textOf = (stream: ReadableStream<Uint8Array>) => new Response(stream).text();
const streamOf = (text: string) => new Response(text).body as ReadableStream<Uint8Array>;

function database() {
  const db = new DatabaseSync(":memory:");
  const storage: ReadableStorageLike = {
    sql: {
      exec(sql) {
        const statement = db.prepare(sql);
        const columnNames = statement.columns().map(({ name }) => name);
        return { columnNames, toArray: () => statement.all(), raw: () => (function* () {
          for (const row of statement.iterate()) yield columnNames.map((name) => row[name]);
        })() };
      },
    },
  };
  const sql = new Sql({ execute: async (statements) => statements.map(({ sql, params = [] }) => db.prepare(sql).all(...params) as SqlRow[]) });
  return { db, storage, sql, target: { exec: (sql: string, params: readonly (string | number | null | Uint8Array)[]) => void db.prepare(sql).run(...params) } };
}

describe("a copy of a database", () => {
  const filled = async () => {
    const from = database();
    await initStoreSchema(from.sql);
    from.db.exec("INSERT INTO images (hash) VALUES (randomblob(32)), (zeroblob(32)); INSERT INTO stories (id) VALUES ('a \"quoted\" story'), ('é\n—'); INSERT INTO environments (id) VALUES ('')");
    return from;
  };

  it("loads as it was: every table, index, and row", async () => {
    const from = await filled();
    const to = database();
    const counts = await loadCopy(copyOf(from.storage, { of: "a" }, () => 0), to.target);
    expect(counts).toMatchObject({ images: 2, stories: 2, environments: 1, renders: 0, schema_version: 1 });
    const schema = ({ db }: ReturnType<typeof database>) => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name").all();
    expect(schema(to)).toEqual(schema(from));
    for (const table of Object.keys(counts)) expect(to.db.prepare(`SELECT * FROM "${table}"`).all()).toEqual(from.db.prepare(`SELECT * FROM "${table}"`).all());
    // This release's code can use it as it is.
    await initStoreSchema(to.sql);
  });

  it("is refused when it was cut short, or is missing a row", async () => {
    const text = await textOf(copyOf((await filled()).storage, {}, () => 0));
    const lines = text.split("\n");
    const refused = (contents: string) => expect(loadCopy(streamOf(contents), database().target)).rejects;
    await refused(lines.slice(0, -2).join("\n") + "\n").toThrow("cut short");
    await refused(text.slice(0, -1)).toThrow("cut short");
    await refused(lines.filter((line) => !line.includes("quoted")).join("\n")).toThrow("rows");
  });
});

describe("keeping a file in B2", () => {
  const LOCKED = { isClientAuthorizedToRead: true, value: { mode: "compliance", retainUntilTimestamp: 30 * DAY } };
  /** B2, as its docs say it answers, with some requests failing first. */
  const fake = ({ failures = [] as [string, number][], fileRetention = LOCKED as unknown } = {}) => {
    const asked: { path: string; headers: Headers; body: Uint8Array }[] = [];
    const answer: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname.split("/").at(-1)!;
      const body = init?.body === undefined ? new Uint8Array() : new Uint8Array(await new Response(init.body).arrayBuffer());
      asked.push({ path, headers: new Headers(init?.headers), body });
      const at = failures.findIndex(([name]) => name === path);
      if (at !== -1) return Response.json({ code: "service_unavailable", message: "a private name" }, { status: failures.splice(at, 1)[0]![1] });
      if (path === "b2_authorize_account") return Response.json({ authorizationToken: "session", apiInfo: { storageApi: { apiUrl: "https://api.test" } } });
      if (path === "b2_get_upload_url") return Response.json({ uploadUrl: "https://pod.test/whole", authorizationToken: "upload" });
      if (path === "b2_get_upload_part_url") return Response.json({ uploadUrl: "https://pod.test/part", authorizationToken: "upload" });
      return Response.json({ fileId: "file", fileRetention });
    };
    const kept = b2({ keyId: "id", key: "key", bucketId: "bucket", fetch: answer, wait: async () => undefined, now: () => 0, partBytes: 4 });
    return { asked, paths: () => asked.map(({ path }) => path), kept };
  };

  it("sends a small one whole, and a larger one in parts, each with its hash", async () => {
    const small = fake();
    expect(await small.kept.put("projects/7/2026-12-26.jsonl.gz", streamOf("abcd"))).toBe(4);
    const sent = small.asked.at(-1)!;
    expect([sent.path, sent.headers.get("x-bz-file-name"), sent.headers.get("x-bz-content-sha1")]).toEqual(["whole", "projects/7/2026-12-26.jsonl.gz", createHash("sha1").update("abcd").digest("hex")]);

    const large = fake();
    expect(await large.kept.put("a", streamOf("abcdefghij"))).toBe(10);
    const parts = large.asked.filter(({ path }) => path === "part");
    expect(parts.map(({ headers, body }) => [headers.get("x-bz-part-number"), new TextDecoder().decode(body)])).toEqual([["1", "abcd"], ["2", "efgh"], ["3", "ij"]]);
    const finish = JSON.parse(new TextDecoder().decode(large.asked.at(-1)!.body)) as { partSha1Array: string[] };
    expect(finish.partSha1Array).toEqual(parts.map(({ body }) => createHash("sha1").update(body).digest("hex")));
  });

  it("tries somewhere new when an upload fails, never when it's refused, and never says B2's own message", async () => {
    const busy = fake({ failures: [["whole", 503], ["whole", 401]] });
    await busy.kept.put("a", streamOf("ab"));
    expect(busy.paths().filter((path) => path === "b2_get_upload_url")).toHaveLength(3);
    const refused = fake({ failures: [["whole", 403]] });
    await expect(refused.kept.put("a", streamOf("ab"))).rejects.toThrow(/^B2 answered 403 service_unavailable to b2_upload_file$/);
  });

  it("gives up a larger one that's cut off, so half of it is never kept", async () => {
    const { kept, paths } = fake();
    let sent = 0;
    const cut = new ReadableStream<Uint8Array>({ pull: (controller) => (sent++ < 3 ? controller.enqueue(new Uint8Array(4)) : controller.error(new Error("cut off"))) });
    await expect(kept.put("a", cut)).rejects.toThrow("cut off");
    expect(paths().at(-1)).toBe("b2_cancel_large_file");
    expect(paths()).not.toContain("b2_finish_large_file");
  });

  it.each([["no lock", { value: { mode: null, retainUntilTimestamp: null } }], ["one that can be lifted", { value: { mode: "governance", retainUntilTimestamp: 30 * DAY } }], ["a short one", { value: { mode: "compliance", retainUntilTimestamp: 7 * DAY } }], ["one it can't see", { value: null }]])("fails for a file with %s", async (_what, fileRetention) => {
    await expect(fake({ fileRetention }).kept.put("a", streamOf("ab"))).rejects.toThrow("not locked");
  });
});

describe("a night's copies", () => {
  const run = async (over: Partial<Night> = {}) => {
    const kept = new Map<string, string>();
    const done: unknown[] = [];
    let clock = Date.UTC(2026, 11, 26, 7);
    await copyEverything({
      registry: async () => [{ id: "1", name: "one" }, { id: "2", name: "two" }],
      project: async (id) => streamOf(`project ${id}`),
      keep: async (name, contents) => {
        kept.set(name, new TextDecoder().decode(await gunzip(new Uint8Array(await new Response(contents).arrayBuffer()))));
        return 0;
      },
      done: async (night) => void done.push(night),
      now: () => clock,
      wait: async (ms) => void (clock += ms),
      ...over,
    });
    return { kept, done };
  };

  it("keeps the registry and every project, by day", async () => {
    const { kept, done } = await run();
    expect([...kept.keys()].sort()).toEqual(["projects/1/2026-12-26.jsonl.gz", "projects/2/2026-12-26.jsonl.gz", "registry/2026-12-26.jsonl.gz"]);
    expect(kept.get("projects/2/2026-12-26.jsonl.gz")).toBe("project 2");
    expect(kept.get("registry/2026-12-26.jsonl.gz")!.trimEnd().split("\n").map((line) => JSON.parse(line) as unknown).slice(1)).toEqual([{ id: "1", name: "one" }, { id: "2", name: "two" }, { rows: 2 }]);
    expect(done).toEqual([{ day: "2026-12-26", projects: 2, failed: 0 }]);
  });

  it("tries one that failed again, and counts one that never works without stopping the others", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let tries = 0;
    const once = await run({ project: async (id) => (id === "1" && tries++ === 0 ? Promise.reject(new Error("It was written to")) : streamOf(id)) });
    expect(once.done).toEqual([{ day: "2026-12-26", projects: 2, failed: 0 }]);
    const never = await run({ project: async (id) => (id === "1" ? Promise.reject(new Error("no")) : streamOf(id)) });
    expect(never.done).toEqual([{ day: "2026-12-26", projects: 2, failed: 1 }]);
    expect(never.kept.has("projects/2/2026-12-26.jsonl.gz")).toBe(true);
    expect(JSON.stringify(logged.mock.calls)).not.toContain("one");
  });

  it("never says it's done if the registry wasn't kept", async () => {
    const done = vi.fn();
    await expect(run({ done, keep: async () => Promise.reject(new Error("no")) })).rejects.toThrow("no");
    expect(done).not.toHaveBeenCalled();
  });
});
