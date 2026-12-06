// What a person says is wrong with an image, for an agent to act on. Local only, like `render_keys`: it's in the
// project's `store.db`, and not in the store's schema, which D1 also has. Each worktree's folder is its own session, so
// parallel worktrees share a store and never each other's notes.
//
// A note is never marked as sent or done: it's pending until a batch rendered after it shows its story with another
// image (`isActedOn`), so handing notes over again loses nothing.
import { randomUUID } from "node:crypto";
import { access, mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { RawImage, Sql, SqlRow } from "selfie-store";
import type { BoundingBox, NewNote, Note } from "selfie-ui/app";
import { describeNote, pendingNotes } from "selfie-ui/notes";
import { plural } from "selfie-ui/plural";
import { SelfieError } from "./errors.ts";
import { encodePng } from "./png.ts";
import type { Project } from "./project.ts";
import { allOfBatch } from "./sync.ts";

export const CREATE_NOTES_TABLES: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session TEXT NOT NULL,
  story TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  image_hash TEXT,
  box TEXT,
  text TEXT NOT NULL,
  author TEXT NOT NULL,
  at INTEGER NOT NULL
)`,
  "CREATE INDEX IF NOT EXISTS notes_by_session ON notes(session, id)",
  `CREATE TABLE IF NOT EXISTS note_sessions (
  session TEXT PRIMARY KEY,
  latest_batch TEXT NOT NULL
) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS note_waiters (
  session TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  heartbeat_at INTEGER NOT NULL,
  handed TEXT
) WITHOUT ROWID`,
];

/** How long since its last heartbeat an agent still counts as waiting, which is a couple it could miss. */
export const WAITER_STALE_MS = 6_000;
const WAITER_BEAT_MS = 2_000;
/** How often a waiting agent looks for whether it's been handed the notes, which is only a read. */
const WAITER_POLL_MS = 1_000;

/** The notes of one session. */
export interface Notes {
  /** Oldest first. */
  list(): Promise<readonly Note[]>;
  add(note: NewNote, author: string): Promise<void>;
  remove(id: number): Promise<void>;
  /** The newest batch recorded from this folder, which is the one to show. */
  latestBatch(): Promise<string | null>;
  rememberBatch(batchId: string): Promise<void>;
  /** Is an agent waiting in this session now? */
  isWaiting(): Promise<boolean>;
  /** True if this token is the one waiting now, whether it just took over or already was. False if another is alive. */
  beat(token: string): Promise<boolean>;
  stopWaiting(token: string): Promise<void>;
  /** Hands these notes to the agent waiting now, which then prints them. False if none is. */
  handOver(ids: readonly number[]): Promise<boolean>;
  /** The ids of the notes handed to this waiter, or null if none have been. */
  handedTo(token: string): Promise<readonly number[] | null>;
}

export function notesIn(sql: Sql, session: string): Notes {
  return {
    async list() {
      const rows = await sql.run({ sql: "SELECT id, story, batch_id, image_hash, box, text, author, at FROM notes WHERE session = ?1 ORDER BY id", params: [session], idempotent: true });
      return rows.map(toNote);
    },
    async add({ story, batchId, imageHash, box, text }, author) {
      await sql.run({
        // A parameter can't be null, so nothing is an empty string on its way in.
        sql: "INSERT INTO notes(session, story, batch_id, image_hash, box, text, author, at) VALUES (?1, ?2, ?3, NULLIF(?4, ''), NULLIF(?5, ''), ?6, ?7, ?8)",
        params: [session, story, batchId, imageHash ?? "", box === null ? "" : JSON.stringify(box), text, author, Date.now()],
      });
    },
    async remove(id) {
      const removed = await sql.run({ sql: "DELETE FROM notes WHERE session = ?1 AND id = ?2 RETURNING id", params: [session, id] });
      if (removed.length === 0) throw new SelfieError("unknown-note", `This folder has no note ${id}.`);
    },
    async latestBatch() {
      const [row] = await sql.run({ sql: "SELECT latest_batch FROM note_sessions WHERE session = ?1", params: [session], idempotent: true });
      return (row?.latest_batch as string | undefined) ?? null;
    },
    async rememberBatch(batchId) {
      await sql.run({
        sql: `INSERT INTO note_sessions(session, latest_batch) VALUES (?1, ?2)
ON CONFLICT(session) DO UPDATE SET latest_batch = excluded.latest_batch`,
        params: [session, batchId],
        idempotent: true,
      });
    },
    async isWaiting() {
      const [row] = await sql.run({ sql: "SELECT heartbeat_at FROM note_waiters WHERE session = ?1", params: [session], idempotent: true });
      return row !== undefined && Date.now() - (row.heartbeat_at as number) < WAITER_STALE_MS;
    },
    async beat(token) {
      const at = Date.now();
      // One statement, so two agents can't both find the place free and both take it. One taking over starts unhanded.
      const rows = await sql.run({
        sql: `INSERT INTO note_waiters(session, token, heartbeat_at) VALUES (?1, ?2, ?3)
ON CONFLICT(session) DO UPDATE SET token = excluded.token, heartbeat_at = excluded.heartbeat_at,
  handed = CASE WHEN note_waiters.token = excluded.token THEN note_waiters.handed END
WHERE note_waiters.token = excluded.token OR note_waiters.heartbeat_at <= ?4
RETURNING token`,
        params: [session, token, at, at - WAITER_STALE_MS],
      });
      return rows.length > 0;
    },
    async stopWaiting(token) {
      await sql.run({ sql: "DELETE FROM note_waiters WHERE session = ?1 AND token = ?2", params: [session, token], idempotent: true });
    },
    async handOver(ids) {
      const handed = await sql.run({
        sql: "UPDATE note_waiters SET handed = ?2 WHERE session = ?1 AND heartbeat_at > ?3 RETURNING token",
        params: [session, JSON.stringify(ids), Date.now() - WAITER_STALE_MS],
      });
      return handed.length > 0;
    },
    async handedTo(token) {
      const [row] = await sql.run({ sql: "SELECT handed FROM note_waiters WHERE session = ?1 AND token = ?2", params: [session, token], idempotent: true });
      return row === undefined || row.handed === null ? null : (JSON.parse(row.handed as string) as number[]);
    },
  };
}

const toNote = (row: SqlRow): Note => ({
  id: row.id as number,
  story: row.story as string,
  batchId: row.batch_id as string,
  imageHash: row.image_hash as string | null,
  box: row.box === null ? null : (JSON.parse(row.box as string) as BoundingBox),
  text: row.text as string,
  author: row.author as string,
  at: row.at as number,
});

/** The notes still for an agent to act on, as of the newest batch recorded from this folder, or all of them before one. */
export async function pendingInSession(project: Project): Promise<readonly Note[]> {
  const [notes, latest] = await Promise.all([project.notes.list(), project.notes.latestBatch()]);
  if (latest === null || notes.length === 0) return notes;
  // Only what the batch holds, since what it's compared with has no say in whether a note's been acted on.
  const { batch, renders } = await allOfBatch(project.batches, latest);
  const images = new Map(renders.map(({ story, imageHash }) => [story, imageHash ?? null]));
  return pendingNotes(notes, batch, (story) => images.get(story));
}

/** The hunk to paste into any coding agent. Never names a file, since it crosses the review server. */
export function textForAgent(notes: readonly Note[], folder: string): string {
  const header = `Feedback on the Storybook stories in the folder \`${folder}\`, as ${plural(notes.length, "note")}. Run \`selfie notes\` there for each, with a picture of what it's about. When you've acted on them, run \`selfie render\`, so the person sees the change.`;
  const bodies = notes.map((note) => describeNote(note, { withImage: false }));
  return [header, ...bodies].join("\n\n");
}

const BOX_COLOR = [191, 0, 255] as const;
const BOX_THICKNESS = 3;

/** The image, with a box drawn just outside what the note is about, so the box covers none of it. */
export function withBoxDrawn({ width, height, pixels }: RawImage, { x, y, width: boxWidth, height: boxHeight }: BoundingBox): RawImage {
  const out = pixels.slice();
  const [left, top] = [x - BOX_THICKNESS, y - BOX_THICKNESS];
  const [right, bottom] = [x + boxWidth + BOX_THICKNESS, y + boxHeight + BOX_THICKNESS];
  for (let row = Math.max(top, 0); row < Math.min(bottom, height); row++) {
    for (let column = Math.max(left, 0); column < Math.min(right, width); column++) {
      if (row >= y && row < y + boxHeight && column >= x && column < x + boxWidth) continue;
      out.set(BOX_COLOR, (row * width + column) * 3);
    }
  }
  return { width, height, pixels: out };
}

const exists = (file: string) => access(file).then(
  () => true,
  () => false,
);

/** A picture of what a note is about, named for its content, so it's only ever made once. Null if it's about no image. */
async function exportNoteImage(project: Project, { imageHash, box }: Note): Promise<string | null> {
  if (imageHash === null) return null;
  const directory = path.join(project.directory, "notes");
  const file = path.join(directory, `${imageHash}${box === null ? "" : `-${box.x}-${box.y}-${box.width}-${box.height}`}.png`);
  if (await exists(file)) return file;
  const pixels = await project.store.getPixels(imageHash);
  if (pixels === null) return null;
  await mkdir(directory, { recursive: true });
  // Atomic, so a crash can't leave half of one to be found next time.
  await writeFile(`${file}.tmp`, await encodePng(box === null ? pixels : withBoxDrawn(pixels, box)));
  await rename(`${file}.tmp`, file);
  return file;
}

/** Each note still pending, with a picture of it. One at a time, since each may decode a whole image. */
export async function notesForAgent(project: Project, ids?: readonly number[]): Promise<AgentNotes> {
  const chosen = ids === undefined ? await pendingInSession(project) : (await project.notes.list()).filter(({ id }) => ids.includes(id));
  const notes = [];
  for (const note of chosen) notes.push({ ...note, image: await exportNoteImage(project, note) });
  return { folder: project.repo.root, notes };
}

export interface AgentNotes {
  readonly folder: string;
  readonly notes: readonly (Note & { readonly image: string | null })[];
}

/** Blocks until a person hands this waiter the notes, or something stops it, and prints the notes handed over. */
export async function awaitFeedback(
  project: Project,
  { timeoutMs, signal }: { readonly timeoutMs: number; readonly signal?: AbortSignal | undefined },
): Promise<AgentNotes & { readonly outcome: "notes" | "timed-out" | "stopped" }> {
  const { notes } = project;
  const token = randomUUID();
  const nothing = (outcome: "timed-out" | "stopped") => ({ outcome, folder: project.repo.root, notes: [] });
  const deadline = Date.now() + timeoutMs;
  let beaten = Date.now();
  if (!(await notes.beat(token))) throw new SelfieError("already-waiting", "An agent is already waiting for feedback in this folder.");
  try {
    for (;;) {
      if (signal?.aborted) return nothing("stopped");
      const handed = await notes.handedTo(token);
      if (handed !== null) return { outcome: "notes", ...(await notesForAgent(project, handed)) };
      if (Date.now() >= deadline) return nothing("timed-out");
      await delay(WAITER_POLL_MS, undefined, { signal }).catch(() => undefined);
      if (Date.now() - beaten < WAITER_BEAT_MS) continue;
      beaten = Date.now();
      if (!(await notes.beat(token))) throw new SelfieError("already-waiting", "Another agent took over waiting for feedback in this folder.");
    }
  } finally {
    await notes.stopWaiting(token);
  }
}
