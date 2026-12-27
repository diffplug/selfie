// Loads one night's copy of a project into a new SQLite file, and says whether it's whole:
//
//   node scripts/restore-copy.ts <file.jsonl.gz> <new.db>
//
// See OPERATIONS.md -> Nightly copies.
import { createReadStream, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { loadCopy } from "../src/backup/copy.ts";

const [from, to] = process.argv.slice(2);
if (!from || !to) throw new Error("Give a copy's file, and where to make the database.");
if (existsSync(to)) throw new Error(`${to} is there already.`);
// Off while it loads, since a migration may have left a table before one it refers to. Checked below instead.
const db = new DatabaseSync(to, { enableForeignKeyConstraints: false });
db.exec("BEGIN");
const counts = await loadCopy(Readable.toWeb(createReadStream(from).pipe(createGunzip())) as ReadableStream<Uint8Array>, { exec: (sql, params) => void db.prepare(sql).run(...params) });
const dangling = db.prepare("PRAGMA foreign_key_check").all();
if (dangling.length > 0) throw new Error(`${dangling.length} rows refer to a row that isn't there.`);
db.exec("COMMIT");
db.close();
console.table(counts);
