import { chunks, STATEMENTS_PER_REQUEST } from "./chunks.ts";
import { missingHashes, resolvedHashKey } from "./hash-keys.ts";
import { assertImageHash, truncateHexHash } from "./image-hash.ts";
import { InputError } from "./input-error.ts";
import type { Sql, SqlParam, SqlRow, SqlStatement } from "./sql.ts";
import { hexOrNull, uuidBytes } from "./sql-bytes.ts";
import type { Usage } from "./usage.ts";
import { filterStories } from "./stories.ts";

/**
 * The tables behind `RenderBatches`, which `initStoreSchema` creates. Anything repeated across a great
 * many rows is held once and named by an integer: an image, a batch, a story, a commit, an environment,
 * and an actor. Those keys stay private to this store: everything this
 * module takes or returns names each by its own text. See `docs/specs/renders.md` -> Schema.
 */
export const CREATE_BATCH_TABLES: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS environments (key INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE) STRICT",
  "CREATE TABLE IF NOT EXISTS stories (key INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE) STRICT",
  "CREATE TABLE IF NOT EXISTS commits (key INTEGER PRIMARY KEY, sha_bytes BLOB NOT NULL CHECK (length(sha_bytes) IN (20, 32))) STRICT",
  "CREATE UNIQUE INDEX IF NOT EXISTS commits_by_sha ON commits(sha_bytes)",
  "CREATE TABLE IF NOT EXISTS actors (key INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE) STRICT",
  `CREATE TABLE IF NOT EXISTS render_batches (
  key INTEGER PRIMARY KEY,
  id BLOB NOT NULL UNIQUE CHECK (length(id) = 16),
  commit_key INTEGER NOT NULL REFERENCES commits(key),
  environment_key INTEGER NOT NULL REFERENCES environments(key),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  failed_count INTEGER,
  dirty INTEGER NOT NULL CHECK (dirty IN (0, 1)),
  story_filter TEXT,
  reused_from_batch BLOB CHECK (length(reused_from_batch) = 16),
  scale REAL NOT NULL,
  viewport_width INTEGER NOT NULL,
  viewport_height INTEGER NOT NULL,
  branch TEXT,
  storybook_key INTEGER REFERENCES built_storybooks(key)
) STRICT`,
  "CREATE INDEX IF NOT EXISTS batches_by_commit ON render_batches(commit_key, environment_key, started_at)",
  "CREATE INDEX IF NOT EXISTS batches_by_branch ON render_batches(branch, environment_key, started_at)",
  // The newest finished batch of all, and the newest of every story, in `batchesAt`'s order: each is its index's last entry.
  "CREATE INDEX IF NOT EXISTS finished_batches ON render_batches(started_at, id) WHERE finished_at IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS finished_whole_batches ON render_batches(started_at, id) WHERE finished_at IS NOT NULL AND story_filter IS NULL",
  `CREATE TABLE IF NOT EXISTS renders (
  batch_key INTEGER NOT NULL REFERENCES render_batches(key),
  story_key INTEGER NOT NULL REFERENCES stories(key),
  image_key INTEGER REFERENCES images(key),
  failure TEXT,
  viewport_width INTEGER,
  viewport_height INTEGER,
  PRIMARY KEY (batch_key, story_key),
  CHECK (image_key IS NOT NULL OR failure IS NOT NULL),
  CHECK ((viewport_width IS NULL) = (viewport_height IS NULL))
) STRICT, WITHOUT ROWID`,
  // By commit first, since what history reaches is read a commit at a time. An image key of 0, which no
  // image is ever given, is a decision on a story being gone, so that column can't be a foreign key. Its
  // batch may never have come here, so that stays an ID.
  `CREATE TABLE IF NOT EXISTS decisions (
  environment_key INTEGER NOT NULL REFERENCES environments(key),
  commit_key INTEGER NOT NULL REFERENCES commits(key),
  story_key INTEGER NOT NULL REFERENCES stories(key),
  image_key INTEGER NOT NULL,
  -- 1 undoes an approval, which is kept so it reaches every store that has the approval.
  undone INTEGER NOT NULL CHECK (undone IN (0, 1)),
  decided_at INTEGER NOT NULL,
  actor_key INTEGER NOT NULL REFERENCES actors(key),
  batch_uuid BLOB NOT NULL CHECK (length(batch_uuid) = 16),
  PRIMARY KEY (environment_key, commit_key, story_key, image_key)
) STRICT, WITHOUT ROWID`,
  "CREATE INDEX IF NOT EXISTS decisions_by_image ON decisions(environment_key, story_key, image_key)",
  // Which commits came before which, for a server with no Git to ask. Only ever added to, by whoever pushes.
  `CREATE TABLE IF NOT EXISTS commit_parents (
  commit_key INTEGER NOT NULL REFERENCES commits(key),
  parent_key INTEGER NOT NULL REFERENCES commits(key),
  PRIMARY KEY (commit_key, parent_key)
) STRICT, WITHOUT ROWID`,
  // The other way, from a commit to those whose history holds it.
  "CREATE INDEX IF NOT EXISTS commit_parents_by_parent ON commit_parents(parent_key, commit_key)",
];

// Each as one bound parameter. Renders by what a request of them was measured at, and decisions of about 200 bytes.
const RENDERS_PER_STATEMENT = 49;
const DECISIONS_PER_STATEMENT = 200;
// As one bound parameter, in a statement that gives them all keys.
const NAMES_PER_STATEMENT = 1_000;

// Sizes measured on real D1: `docs/specs/renders.rationale.md`.
const ROWS_PER_PAGE = 5_000;

// Enough to read, and it bounds how large one request can grow.
const MAX_MESSAGE_CHARACTERS = 2_000;

const GIT_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const BATCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A full SHA-1 or SHA-256 commit ID. */
export const isGitSha = (value: string) => GIT_SHA.test(value);
/** What leaves a store to name a batch. */
export const isBatchId = (value: string) => BATCH_ID.test(value);

// Subqueries rather than joins, since a `RETURNING` can't join.
const BATCH_COLUMNS = `lower(hex(id)) AS id_hex, (SELECT lower(hex(sha_bytes)) FROM commits WHERE key = commit_key) AS git_sha,
  (SELECT id FROM environments WHERE key = environment_key) AS environment,
  started_at, finished_at, failed_count, dirty, story_filter, ${hexOrNull("reused_from_batch")} AS reused_hex, scale, viewport_width, viewport_height, branch`;

// The batch named by ?1, found by its unique ID.
const BATCH_BY_ID = `render_batches WHERE id = ${uuidBytes("?1")}`;

const SELECT_BATCH = `SELECT ${BATCH_COLUMNS} FROM ${BATCH_BY_ID}`;

const BATCH_KEY = `(SELECT key FROM ${BATCH_BY_ID})`;
const BATCH_ENVIRONMENT = `(SELECT id FROM environments WHERE key = (SELECT environment_key FROM ${BATCH_BY_ID}))`;
const BATCH_COMMIT_KEY = `(SELECT commit_key FROM ${BATCH_BY_ID})`;
const commitKey = (sha: string) => `(SELECT key FROM commits WHERE sha_bytes = unhex(${sha}))`;
const environmentKey = (id: string) => `(SELECT key FROM environments WHERE id = ${id})`;

/**
 * What an environment's ID says besides its hash, `container-linux-arm64-` of `container-linux-arm64-<16 hex digits>`,
 * or all of an ID that isn't so made. Images are compared only within one kind: `docs/specs/renders.md` -> Environment kinds.
 */
export const environmentKind = (id: string): string => (/-[0-9a-f]{16}$/.test(id) ? id.slice(0, -16) : id);
// The same rule in SQL, with a short pattern since D1 refuses one over 50 bytes.
const kindOf = (id: string) => `CASE WHEN substr(${id}, -17, 1) = '-' AND substr(${id}, -16) NOT GLOB '*[^0-9a-f]*' THEN substr(${id}, 1, length(${id}) - 16) ELSE ${id} END`;
/** The keys of every environment of this one's kind, which this store may hold though it's never seen this one. The range is for the index, as no hex digit sorts after `f`. */
const kindKeys = (id: string) => `SELECT kin.key FROM (SELECT ${kindOf("asked.id")} AS kind FROM (SELECT ${id} AS id) asked) own
  CROSS JOIN environments kin ON kin.id >= own.kind AND kin.id < own.kind || 'g' AND ${kindOf("kin.id")} = own.kind`;
const BATCH_KIND_KEYS = kindKeys(BATCH_ENVIRONMENT);

// The key of a finished batch named by ?2, only ever in an environment of the batch's own kind.
const NAMED_BATCH_KEY = `(SELECT b.key FROM render_batches b
  WHERE b.id = ${uuidBytes("?2")} AND b.finished_at IS NOT NULL
    AND b.environment_key IN (${BATCH_KIND_KEYS}))`;

// A story and image can have a decision per commit. What reads one without history in hand wants the
// newest, as `newestFirst` orders them. A batch is at one commit, so the commit's and environment's keys only settle rows no store tells apart.
// The index is named since SQLite, without statistics, picks the primary key, and so reads every decision
// in the environment for every render: `docs/specs/renders.rationale.md` -> Finding a decision by its image.
// A story being gone is decided at an image key of 0.
const newestDecisionOn = (story: string, image: string) => `LEFT JOIN decisions d ON (d.environment_key, d.commit_key) = (
    SELECT n.environment_key, n.commit_key FROM decisions n INDEXED BY decisions_by_image
    WHERE n.environment_key IN (${BATCH_KIND_KEYS}) AND n.story_key = ${story} AND n.image_key = ${image}
    ORDER BY n.decided_at DESC, n.undone DESC, n.batch_uuid DESC, n.commit_key DESC, n.environment_key DESC LIMIT 1)
  AND d.story_key = ${story} AND d.image_key = ${image}
LEFT JOIN actors a ON a.key = d.actor_key`;

const DECISION_WORD = "CASE d.undone WHEN 1 THEN 'undone' WHEN 0 THEN 'approved' END";

/** A comparison's statements, of the batch named by ?1 against the one whose key `baselineKey` reads, with any condition `and` adds. */
const againstBatch = (baselineKey: string, and = "") => ({
  // `gs` joins before the images so that a row left out never reads them.
  comparedPage: `SELECT rs.story_key, s.id AS story, ${hexOrNull("i.hash")} AS image_hash, rs.failure,
  ${hexOrNull("gi.hash")} AS golden_hash, ${DECISION_WORD} AS decision, a.name AS actor, d.decided_at
FROM render_batches r
CROSS JOIN renders rs ON rs.batch_key = r.key
LEFT JOIN renders gs ON gs.batch_key = ${baselineKey} AND gs.story_key = rs.story_key
LEFT JOIN images i ON i.key = rs.image_key
LEFT JOIN images gi ON gi.key = gs.image_key
${newestDecisionOn("rs.story_key", "rs.image_key")}
LEFT JOIN stories s ON s.key = rs.story_key
WHERE r.id = ${uuidBytes("?1")}${and} AND rs.story_key > CAST(?3 AS INTEGER)
  AND (CAST(?5 AS INTEGER) = 1 OR rs.failure IS NOT NULL
    OR rs.image_key IS NOT gs.image_key)
ORDER BY rs.story_key
LIMIT CAST(?4 AS INTEGER)`,
  removedPage: `SELECT gs.story_key, s.id AS story, ${hexOrNull("gi.hash")} AS golden_hash, ${DECISION_WORD} AS decision, a.name AS actor, d.decided_at
FROM renders gs
JOIN images gi ON gi.key = gs.image_key
JOIN stories s ON s.key = gs.story_key
${newestDecisionOn("gs.story_key", "0")}
WHERE gs.batch_key = ${baselineKey}${and} AND gs.story_key > CAST(?3 AS INTEGER)
  AND NOT EXISTS (SELECT 1 FROM renders rs
    WHERE rs.batch_key = ${BATCH_KEY} AND rs.story_key = gs.story_key)
ORDER BY gs.story_key
LIMIT CAST(?4 AS INTEGER)`,
  unchangedCount: `SELECT COUNT(*) AS total
FROM renders rs
JOIN renders gs ON gs.batch_key = ${baselineKey} AND gs.story_key = rs.story_key
WHERE rs.batch_key = ${BATCH_KEY}${and} AND rs.image_key = gs.image_key AND rs.failure IS NULL`,
});

/** A comparison's statements, against the finished batch named by ?2. */
const AGAINST_BATCH = againstBatch(NAMED_BATCH_KEY);

// Counted in the statement that marks the batch, so statements that never landed can't be
// marked finished. Running it again changes nothing, since a finished batch takes no rows.
const FINISH_BATCH = `UPDATE render_batches SET
  finished_at = COALESCE(finished_at, CAST(?2 AS INTEGER)),
  failed_count = c.failed
FROM (
  SELECT COUNT(*) AS total, COALESCE(SUM(failure IS NOT NULL), 0) AS failed
  FROM renders
  WHERE batch_key = ${BATCH_KEY}
) AS c
WHERE render_batches.id = ${uuidBytes("?1")} AND c.total = CAST(?3 AS INTEGER)
RETURNING ${BATCH_COLUMNS}`;

const BATCH_PAGE_TAIL = `WHERE r.id = ${uuidBytes("?1")} AND rs.story_key > CAST(?2 AS INTEGER)
ORDER BY rs.story_key
LIMIT CAST(?3 AS INTEGER)`;

const READ_BATCH_PAGE = `SELECT rs.story_key, s.id AS story, ${hexOrNull("i.hash")} AS image_hash, rs.failure, rs.viewport_width, rs.viewport_height
FROM render_batches r
CROSS JOIN renders rs ON rs.batch_key = r.key
LEFT JOIN images i ON i.key = rs.image_key
LEFT JOIN stories s ON s.key = rs.story_key
${BATCH_PAGE_TAIL}`;

const READ_RENDERS_PAGE = `SELECT rs.story_key, s.id AS story, ${hexOrNull("i.hash")} AS image_hash, rs.failure
FROM render_batches r
CROSS JOIN renders rs ON rs.batch_key = r.key
LEFT JOIN images i ON i.key = rs.image_key
LEFT JOIN stories s ON s.key = rs.story_key
${BATCH_PAGE_TAIL}`;

// Read one range of the primary key per commit and environment of the kind. A page can end among decisions on the same
// story at one commit, including removals (key 0) and collisions (negative image keys).
const decisionPage = (environment: string, commits: string) => `SELECT d.commit_key, d.environment_key, d.story_key, d.image_key,
  e.id AS environment, s.id AS story, ${hexOrNull("i.hash")} AS image_hash, ${DECISION_WORD} AS decision,
  a.name AS actor, d.decided_at, lower(hex(d.batch_uuid)) AS batch_hex, lower(hex(c.sha_bytes)) AS git_sha
FROM commits c
CROSS JOIN environments e
CROSS JOIN decisions d ON d.environment_key = e.key AND d.commit_key = c.key
CROSS JOIN actors a ON a.key = d.actor_key
CROSS JOIN stories s ON s.key = d.story_key
LEFT JOIN images i ON i.key = d.image_key
WHERE c.key IN (${commits}) AND e.key IN (${kindKeys(environment)})
  AND (d.commit_key, d.environment_key, d.story_key, d.image_key) > (CAST(?2 AS INTEGER), CAST(?3 AS INTEGER), CAST(?4 AS INTEGER), CAST(?5 AS INTEGER))
ORDER BY c.key, e.key, d.story_key, d.image_key
LIMIT CAST(?6 AS INTEGER)`;

const decisionCursor = (after?: SqlRow) =>
  after === undefined ? [0, 0, 0, 0, ROWS_PER_PAGE] : [String(after.commit_key), String(after.environment_key), String(after.story_key), String(after.image_key), ROWS_PER_PAGE];

const DECISIONS_AT = decisionPage(
  "?1",
  "SELECT c.key FROM json_each(?7) j CROSS JOIN commits c ON c.sha_bytes = unhex(j.value) WHERE c.key >= CAST(?2 AS INTEGER)",
);

const decisionsAtPage = (environment: string, commits: readonly string[]) => {
  const list = JSON.stringify(commits);
  return (after?: SqlRow): SqlStatement => ({ sql: DECISIONS_AT, params: [environment, ...decisionCursor(after), list], idempotent: true });
};

// Both walks use UNION by key. A merge or even a cycle in a received graph visits each commit once.
const REACH_OF_BATCH = `WITH RECURSIVE reach(key) AS (
  SELECT commit_key FROM ${BATCH_BY_ID}
  UNION
  SELECT p.parent_key FROM reach CROSS JOIN commit_parents p ON p.commit_key = reach.key
)`;

// Walk from every changed commit at once. UNION visits a shared descendant just once.
// A caller that already posted for a commit can leave it out of the result with ?4.
const BATCHES_REACHING = `WITH RECURSIVE descendants(key) AS (
  SELECT c.key FROM json_each(?1) j CROSS JOIN commits c ON c.sha_bytes = unhex(j.value)
  UNION
  SELECT p.commit_key FROM descendants CROSS JOIN commit_parents p ON p.parent_key = descendants.key
)
SELECT ${BATCH_COLUMNS} FROM render_batches
WHERE key IN (
  SELECT (SELECT b.key FROM render_batches b
    WHERE b.commit_key = descendants.key AND b.environment_key IN (${kindKeys("?2")}) AND b.finished_at IS NOT NULL
    ORDER BY b.started_at DESC, b.id DESC LIMIT 1)
  FROM descendants WHERE descendants.key IS NOT ${commitKey("?4")}
)
ORDER BY started_at DESC, id DESC
LIMIT CAST(?3 AS INTEGER)`;

const DECISIONS_REACHED = `${REACH_OF_BATCH}
${decisionPage(BATCH_ENVIRONMENT, "SELECT key FROM reach WHERE key >= CAST(?2 AS INTEGER)")}`;

const decisionsReached = (batchId: string, after?: SqlRow): SqlStatement => ({
  sql: DECISIONS_REACHED,
  params: [batchId, ...decisionCursor(after)],
  idempotent: true,
});

/**
 * The newest finished batch of a branch among these commits, as `batchesAt` orders them, in an environment of another's kind, and never at that one's own commit.
 * Only one from a clean tree that rendered every story, since a base's images stand for all that its commit shows.
 * The newest in each environment first, which its index ends at, rather than sorting every batch the branch has.
 */
const newestOfBranchWhere = (branch: string, environmentKeys: string, commit: string, commits: string, columns = BATCH_COLUMNS) => `SELECT ${columns} FROM render_batches
WHERE key IN (SELECT (SELECT b.key FROM render_batches b
    WHERE b.branch = ${branch} AND b.finished_at IS NOT NULL AND b.dirty = 0 AND b.story_filter IS NULL AND b.environment_key = kind.key AND b.commit_key != ${commit} AND b.commit_key IN (${commits})
    ORDER BY b.started_at DESC, b.id DESC LIMIT 1)
  FROM (${environmentKeys}) kind)
ORDER BY started_at DESC, id DESC LIMIT 1`;

const baseReached = (columns?: string) =>
  newestOfBranchWhere("?2", BATCH_KIND_KEYS, BATCH_COMMIT_KEY, "SELECT key FROM reach", columns);

const BASE_REACHED = `${REACH_OF_BATCH}
${baseReached()}`;

// A comparison's statements against the base of the batch named by ?1, on the default branch named by ?2, which
// read nothing when there's none. `docs/specs/renders.md` -> Approved since a base.
const BASE_REACHED_KEY = `(${baseReached("key")})`;
const AGAINST_BASE_REACHED = Object.fromEntries(
  Object.entries(againstBatch(BASE_REACHED_KEY, ` AND ${BASE_REACHED_KEY} IS NOT NULL`)).map(([name, sql]) => [name, `${REACH_OF_BATCH}\n${sql}`]),
) as ReturnType<typeof againstBatch>;

// A commit this store has never heard of has no batch to leave out, and no key, which no commit is given as 0.
const baseAmongIn = (environmentKeys: string) => newestOfBranchWhere("?1", environmentKeys, `COALESCE(${commitKey("?3")}, 0)`, "SELECT c.key FROM json_each(?4) j CROSS JOIN commits c ON c.sha_bytes = unhex(j.value)");

const BASE_AMONG = baseAmongIn(kindKeys("?2"));
const BASE_AMONG_EXACTLY = baseAmongIn("SELECT key FROM environments WHERE id = ?2");

// ?2 names the baseline: a batch for `AGAINST_BATCH`, and the default branch for `AGAINST_BASE_REACHED`.
const comparedPage = (against: ReturnType<typeof againstBatch>, batchId: string, baseline: string, after: string, includeUnchanged: boolean): SqlStatement => ({
  sql: against.comparedPage,
  params: [batchId, baseline, after, ROWS_PER_PAGE, includeUnchanged ? 1 : 0],
  idempotent: true,
});
const removedPage = (against: ReturnType<typeof againstBatch>, batchId: string, baseline: string, after: string): SqlStatement => ({
  sql: against.removedPage,
  params: [batchId, baseline, after, ROWS_PER_PAGE],
  idempotent: true,
});

const rendersPage = (batchId: string, after: string): SqlStatement => ({ sql: READ_RENDERS_PAGE, params: [batchId, after, ROWS_PER_PAGE], idempotent: true });

/** The batch named, then what `alongside` reads, then the batch's first page of renders: one request for a batch shorter than a page. */
const withRenders = (batchId: string, alongside: readonly SqlStatement[] = []): SqlStatement[] => [
  { sql: SELECT_BATCH, params: [batchId], idempotent: true },
  ...alongside,
  rendersPage(batchId, START),
];

const COMMITS_OF_BRANCH = `SELECT DISTINCT lower(hex(c.sha_bytes)) AS git_sha FROM render_batches r JOIN commits c ON c.key = r.commit_key
WHERE r.branch = ?1 AND r.environment_key IN (${kindKeys("?2")}) AND r.started_at BETWEEN CAST(?3 AS INTEGER) AND CAST(?4 AS INTEGER)`;

const COUNT_RENDERS = `SELECT COUNT(*) AS total FROM renders
WHERE batch_key = ${BATCH_KEY}`;

/** A statement's rows as `v`, from one JSON parameter, which holds any number of them and can say null, as a bound one can't. */
const jsonRows = (parameter: string, columns: readonly string[]) => `v(${columns.join(", ")}) AS (
  SELECT ${columns.map((_, i) => `json_extract(value, '$[${i}]')`).join(", ")}
  FROM json_each(${parameter})
)`;

// A row with a hash the images table lacks, or one a finished batch doesn't hold exactly, matches
// nothing, so the statement returns too few rows, which is how `recordRenders` knows. One a finished
// batch holds exactly is written over with the same values, so a push that overlaps another of the
// same batch finishes too.
const RECORD_RENDERS = `WITH ${jsonRows("?2", ["story", "image_hash", "image_prefix", "failure", "viewport_width", "viewport_height"])}
INSERT INTO renders(batch_key, story_key, image_key, failure, viewport_width, viewport_height)
SELECT r.key, s.key, ${resolvedHashKey("images", "v.image_hash", "v.image_prefix")} AS resolved_key, v.failure, v.viewport_width, v.viewport_height
FROM render_batches r CROSS JOIN v CROSS JOIN stories s ON s.id = v.story LEFT JOIN images candidate ON candidate.key = v.image_prefix
WHERE r.id = ${uuidBytes("?1")} AND (v.image_hash IS NULL OR resolved_key IS NOT NULL) AND (r.finished_at IS NULL OR EXISTS (
  SELECT 1 FROM renders held LEFT JOIN images i ON i.key = held.image_key
  WHERE held.batch_key = r.key AND held.story_key = s.key AND i.hash IS unhex(v.image_hash) AND held.failure IS v.failure
    AND held.viewport_width IS v.viewport_width AND held.viewport_height IS v.viewport_height))
ON CONFLICT(batch_key, story_key) DO UPDATE SET
  image_key = excluded.image_key, failure = excluded.failure,
  viewport_width = excluded.viewport_width, viewport_height = excluded.viewport_height
RETURNING 1 AS written`;

// A decision with no image is on a story being gone, which is held as an image key of 0.
const UPSERT_DECISION = `WITH ${jsonRows("?2", ["story", "image_hash", "image_prefix", "sha", "undone", "decided_at", "actor", "batch_id"])}
INSERT INTO decisions(environment_key, commit_key, story_key, image_key, undone, decided_at, actor_key, batch_uuid)
SELECT ${environmentKey("?1")}, c.key, s.key, COALESCE(${resolvedHashKey("images", "v.image_hash", "v.image_prefix")}, 0), v.undone, v.decided_at, a.key, ${uuidBytes("v.batch_id")}
FROM v
CROSS JOIN commits c ON c.sha_bytes = unhex(v.sha)
CROSS JOIN stories s ON s.id = v.story
CROSS JOIN actors a ON a.name = v.actor
LEFT JOIN images candidate ON candidate.key = v.image_prefix
WHERE true
ON CONFLICT(environment_key, commit_key, story_key, image_key) DO UPDATE SET
  undone = excluded.undone, decided_at = excluded.decided_at, actor_key = excluded.actor_key, batch_uuid = excluded.batch_uuid`;
// The batch is last, so that two stores told the same two decisions in either order keep the same one.
const MERGE_DECISION = `${UPSERT_DECISION}
WHERE (excluded.decided_at, excluded.undone, excluded.batch_uuid) > (decisions.decided_at, decisions.undone, decisions.batch_uuid)`;

const NAME_COLUMNS = { environments: "id", stories: "id", commits: "sha_bytes", actors: "name" } as const;

/** Gives these their keys, if they have none. Safe to send again, and writes nothing for a name already here. */
function nameStatements(table: keyof typeof NAME_COLUMNS, names: readonly string[]): SqlStatement[] {
  const column = NAME_COLUMNS[table];
  const value = table === "commits" ? "unhex(value)" : "value";
  return chunks([...new Set(names)], NAMES_PER_STATEMENT).map((group) => ({
    sql: `INSERT INTO ${table}(${column}) SELECT ${value} FROM json_each(?1) WHERE true ON CONFLICT(${column}) DO NOTHING`,
    params: [JSON.stringify(group)],
    idempotent: true,
  }));
}

/** A window to lay a story out in, in CSS pixels. */
export interface Viewport {
  readonly width: number;
  readonly height: number;
}

/**
 * What a batch recorded for one story: the stored image's hash, why it failed, or both, for a story
 * that rendered and then failed, such as by its play function throwing.
 */
export type RecordedRender = {
  /** The story ID, with any render variant in it. Opaque here. */
  readonly story: string;
  /** The window it laid out in, only if that isn't its batch's. */
  readonly viewport?: Viewport | undefined;
} & (
  | { readonly imageHash: string; readonly failure?: string | undefined }
  | { readonly failure: string; readonly imageHash?: undefined }
);

/**
 * - `recording`: not finished. It is still being written, or its writer crashed, so it
 *   may lack renders. After a crash, start a new batch.
 * - `complete`: finished, and every story rendered.
 * - `failed`: finished, and at least one story failed to render.
 */
export type BatchStatus = "recording" | "complete" | "failed";

/** The `--story` patterns that limited a batch, and those that matched nothing. */
export interface StoryFilter {
  readonly patterns: readonly string[];
  readonly unmatched: readonly string[];
}

export interface RenderBatch {
  readonly id: string;
  readonly gitSha: string;
  readonly environment: string;
  readonly status: BatchStatus;
  readonly startedAt: number;
  /** Null until finished, as is `failedCount`. */
  readonly finishedAt: number | null;
  readonly failedCount: number | null;
  /** The working tree had changes, so the images may not describe `gitSha`. Never accepted. */
  readonly dirty: boolean;
  /** Null if every story was asked for. */
  readonly storyFilter: StoryFilter | null;
  /**
   * The batch that really rendered these images, or null if this one did. An ID only: it says where
   * the pixels came from, and `gitSha` still says what the batch was recorded against.
   */
  readonly reusedFromBatch: string | null;
  /** Image pixels per CSS pixel, which the environment's ID hides inside its hash. */
  readonly scale: number;
  /** The window a story lays out in, unless it declares its own, which the environment's ID also hides. */
  readonly viewport: Viewport;
  /** What HEAD was on, which keeps a branch's batches together when a rebase leaves their commits behind. Null if detached. */
  readonly branch: string | null;
}

/** An approval, or an undo of one, which reads as no approval but says who undid it. */
export type DecisionKind = "approved" | "undone";

export interface Decision {
  readonly decision: DecisionKind;
  readonly actor: string;
  /** Milliseconds since the epoch. */
  readonly at: number;
}

export type RenderState = "unchanged" | "changed" | "added" | "removed" | "failed";

/** Whether a render in this state can take a decision: on its image, or on a story being gone. */
export const isDecidable = (state: RenderState): boolean => state === "changed" || state === "added" || state === "removed";

/** Whether a render's image is approved here. One whose approval was undone isn't. */
export const isApproved = ({ decision }: { readonly decision: Decision | null }): boolean => decision?.decision === "approved";

/** Whether a render still waits for someone: it takes a decision, and isn't approved. */
export const isUndecided = (render: Pick<ComparedRender, "state" | "decision">): boolean => isDecidable(render.state) && !isApproved(render);

/** Whether a render takes this decision. Taking back what isn't approved would only say it's still undecided. */
export const takesDecision = (decision: DecisionKind, render: ComparedRender): boolean => isDecidable(render.state) && (decision === "approved" || isApproved(render));

export interface ComparedRender {
  readonly story: string;
  readonly state: RenderState;
  /** The batch's image. Null if `removed`, and if `failed` with nothing rendered. */
  readonly imageHash: string | null;
  /** The baseline's image. Null if `added`, and if `failed` with no golden for this name. */
  readonly goldenHash: string | null;
  /** The batch whose approval made `goldenHash` the reference, when it came from approvals. */
  readonly goldenBatchId?: string;
  /** Why it failed, or null unless `failed`. */
  readonly failure: string | null;
  /** The decision on exactly `imageHash` for this name, if there is one. */
  readonly decision: Decision | null;
}

/** What a batch's history has approved since its base, which reads as unchanged against what's approved now. */
export interface ApprovedSince {
  /** The default branch's batch it's told apart from, or null if its commit reaches none, and then every approval counts. */
  readonly base: RenderBatch | null;
  /** Each as the base would compare it, so `goldenHash` is what it replaced, and with the batch it was approved on. */
  readonly renders: readonly (ComparedRender & { readonly approvedIn: string })[];
}

/**
 * What a batch changed since its base, as the base's own images compare it, approved or not, so a branch's
 * change can be told apart from what it inherited. See `docs/specs/renders.md` -> Changed since a base.
 */
export interface SinceBase {
  /** The default branch's batch it's compared with, or null if its commit reaches none, and then there's nothing to say. */
  readonly base: RenderBatch | null;
  /**
   * Each that differs from the base, with `goldenHash` the base's image, `goldenBatchId` the base, and the
   * decision on exactly its image as approvals have it. `approvedIn` is the batch whose approval made its image
   * what's approved, when it reads as unchanged against approvals, or approved its being gone, when approvals
   * no longer list it, and otherwise null. A story the batch's filter left out isn't among them.
   */
  readonly renders: readonly (ComparedRender & { readonly approvedIn: string | null })[];
}

/**
 * The stories a comparison reads as removed only because the batch's filter left them out, which says nothing
 * about whether they're gone. See `docs/specs/renders.md` -> Approvals.
 */
export function leftOutByFilter({ storyFilter }: RenderBatch, renders: readonly ComparedRender[]): ReadonlySet<ComparedRender> {
  if (storyFilter === null) return new Set();
  const removed = renders.filter(({ state }) => state === "removed").map((render) => ({ id: render.story, render }));
  const asked = new Set(filterStories(removed, storyFilter.patterns).stories);
  return new Set(removed.filter((story) => !asked.has(story)).map(({ render }) => render));
}

export interface Comparison {
  readonly batch: RenderBatch;
  /**
   * In name order, the batch's differences from the baseline and anything failed, then
   * the removed renders. Other unchanged ones only if asked for.
   */
  readonly renders: readonly ComparedRender[];
  /** How many of the batch's renders are `unchanged`, whether listed or not. */
  readonly unchangedCount: number;
}

export interface CompareOptions {
  /** List every unchanged render too. Reads and returns far more. */
  readonly includeUnchanged?: boolean;
}

export interface DecisionRequest {
  /** With each render's story, this is its name. */
  readonly environment: string;
  readonly decision: DecisionKind;
  readonly actor: string;
  /** No image means approving that the story is gone. */
  readonly renders: readonly { readonly story: string; readonly imageHash: string | null }[];
  /** The batch this was decided on, and so the commit it counts from. */
  readonly on: { readonly batchId: string; readonly gitSha: string };
}

/** A decision with where it was made, as history reads it. */
export interface PlacedDecision extends Decision {
  readonly story: string;
  /** Null for a removal. */
  readonly imageHash: string | null;
  readonly batchId: string;
  /** The commit it counts from. */
  readonly gitSha: string;
}

/** A decision history reaches, with the environment it was made in, which may be another of the kind asked about. */
export interface ReachedDecision extends PlacedDecision {
  readonly environment: string;
}

/** A batch as another store holds it, which keeps its identity and its times here. */
export type ReceivedBatch = Omit<RenderBatch, "status" | "finishedAt" | "failedCount" | "branch"> & { readonly branch?: string | null };

/** What a batch holds, as a page of a read by name. */
export interface BatchPage {
  readonly batch: RenderBatch;
  readonly renders: readonly RecordedRender[];
  /** Where the next page starts, or null if this is the last. */
  readonly next: string | null;
}

export type BatchErrorCode =
  | "unknown-batch"
  /** The batch is finished, and holds other renders than these. */
  | "batch-finished"
  /** The batch is still `recording`, so it can't be compared. */
  | "batch-not-finished"
  /** Finishing was asked for with a different count than the batch holds. */
  | "wrong-render-count"
  /** A render named an image that isn't stored. */
  | "unknown-image"
  /** A batch with this ID is already here, and it isn't this one. */
  | "batch-conflict"
  | "no-baseline-batch";

/** The request can't apply to the data as it stands. */
export class BatchError extends Error {
  override readonly name = "BatchError";
  readonly code: BatchErrorCode;

  constructor(code: BatchErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface RenderBatchesPlumbing {
  readonly sql: Sql;
  /** Counts the renders it records, if it's given. */
  readonly usage?: Usage | undefined;
  /** Defaults to `Date.now`. Tests inject one to control time. */
  readonly now?: () => number;
}

/**
 * Render batches, comparisons, and decisions, over `Sql` alone. Every statement is safe
 * to resend, and nothing relies on a set of statements being atomic. See `docs/specs/renders.md`.
 */
export class RenderBatches {
  readonly #sql: Sql;
  readonly #usage: Usage | undefined;
  readonly #now: () => number;

  constructor({ sql, usage, now = Date.now }: RenderBatchesPlumbing) {
    this.#sql = sql;
    this.#usage = usage;
    this.#now = now;
  }

  /** Starts a batch, which stays `recording` until `finishBatch`. */
  async beginBatch(options: {
    gitSha: string;
    environment: string;
    scale: number;
    viewport: Viewport;
    dirty: boolean;
    storyFilter?: StoryFilter | null;
    reusedFromBatch?: string | null;
    branch?: string | null;
  }): Promise<RenderBatch> {
    const batch: ReceivedBatch & { branch: string | null } = { storyFilter: null, reusedFromBatch: null, branch: null, ...options, id: crypto.randomUUID(), startedAt: this.#now() };
    await this.#sql.batch(insertBatchStatements(batch));
    return { ...batch, status: "recording", finishedAt: null, failedCount: null };
  }

  /**
   * Starts holding a batch that began in another store, under its own ID and times. If it's
   * already here, this says how far it got, so a resend can carry on: an unfinished one
   * takes its renders again, and a finished one needs nothing. Throws if that ID is here
   * for different facts, since a batch never changes.
   */
  async receiveBatch(received: ReceivedBatch): Promise<RenderBatch> {
    const rows = await this.#sql.batch([...insertBatchStatements(received), { sql: SELECT_BATCH, params: [received.id], idempotent: true }]);
    const batch = toBatch(rows.at(-1)![0]!);
    const held = batchFacts(batch);
    if (batchFacts(received).some((fact, at) => fact !== held[at])) {
      throw new BatchError("batch-conflict", `Batch ${received.id} is already here, and it isn't this one`);
    }
    return batch;
  }

  /**
   * Adds renders to a `recording` batch. A failure can leave any of them written, so
   * after one, send them again: a name the batch already holds takes the newer result.
   * A finished batch takes only renders exactly as it holds them, which changes nothing.
   * Each image must already be stored, by `Store.putImages`.
   */
  async recordRenders(batchId: string, renders: readonly RecordedRender[]): Promise<void> {
    const names = new Set<string>();
    for (const { story, imageHash, viewport } of renders) {
      assertNamePart(story, "story");
      if (imageHash !== undefined) assertImageHash(imageHash);
      if (viewport !== undefined) assertViewport(viewport);
      if (names.has(story)) throw new InputError(`Story recorded twice in one call: ${story}`);
      names.add(story);
    }

    // Each with how many rows it must return, one for each render it wrote.
    const statements = [
      ...nameStatements("stories", [...names]).map((statement) => ({ statement, rows: 0 })),
      ...chunks(renders, RENDERS_PER_STATEMENT).map((group) => ({
        statement: {
          sql: RECORD_RENDERS,
          params: [batchId, JSON.stringify(group.map(({ story, imageHash, failure, viewport }) => [
            story, imageHash ?? null, imageHash === undefined ? null : truncateHexHash(imageHash),
            // Cut by code point, so a cut never splits a surrogate pair.
            failure === undefined ? null : Array.from(failure.replaceAll("\0", "")).slice(0, MAX_MESSAGE_CHARACTERS).join(""),
            viewport?.width ?? null, viewport?.height ?? null,
          ]))],
          idempotent: true,
        },
        rows: group.length,
      })),
    ];
    for (const group of chunks(statements, STATEMENTS_PER_REQUEST)) {
      const recording = group.map(({ statement }) => statement);
      // Counting returns no rows, so it doesn't change how many come back.
      const results = await this.#sql.batch(this.#usage?.countingRenders(batchId, names, recording) ?? recording);
      const written = results.reduce((sum, rows) => sum + rows.length, 0);
      const sent = group.reduce((sum, { rows }) => sum + rows, 0);
      if (written < sent) {
        const batch = await this.getBatch(batchId);
        if (batch === null) throw new BatchError("unknown-batch", `No batch ${batchId}`);
        if (batch.status !== "recording") throw new BatchError("batch-finished", `Batch ${batchId} is finished, and holds other renders than these`);
        throw new BatchError("unknown-image", `${sent - written} renders were not recorded, since their images are not stored`);
      }
    }
  }

  /** Those of a batch's stories that laid out in a window other than the batch's. */
  async storyViewportsOf(batchId: string): Promise<Readonly<Record<string, Viewport>>> {
    const rows = await this.#sql.run({
      sql: `SELECT s.id AS story, rs.viewport_width, rs.viewport_height
FROM render_batches r CROSS JOIN renders rs ON rs.batch_key = r.key JOIN stories s ON s.key = rs.story_key
WHERE r.id = ${uuidBytes("?1")} AND rs.viewport_width IS NOT NULL`,
      params: [batchId],
      idempotent: true,
    });
    return Object.fromEntries(rows.map((row) => [row.story as string, viewportOf(row)]));
  }

  /**
   * Ends a batch, if it holds exactly `expectedCount` renders, failed ones included.
   * If not it stays `recording` and this throws, so statements that were lost show here.
   * A batch from another store gives the time it finished there.
   */
  async finishBatch(batchId: string, expectedCount: number, finishedAt: number = this.#now()): Promise<RenderBatch> {
    const [row] = await this.#sql.run({
      sql: FINISH_BATCH,
      params: [batchId, finishedAt, expectedCount],
      idempotent: true,
    });
    if (row !== undefined) return toBatch(row);

    const [batchRows, countRows] = (await this.#sql.batch([
      { sql: SELECT_BATCH, params: [batchId], idempotent: true },
      { sql: COUNT_RENDERS, params: [batchId], idempotent: true },
    ])) as [SqlRow[], SqlRow[]];
    if (batchRows[0] === undefined) throw new BatchError("unknown-batch", `No batch ${batchId}`);
    throw new BatchError("wrong-render-count", `Batch ${batchId} holds ${countRows[0]!.total} renders, not the ${expectedCount} expected`);
  }

  async getBatch(batchId: string): Promise<RenderBatch | null> {
    const [row] = await this.#sql.run({ sql: SELECT_BATCH, params: [batchId], idempotent: true });
    return row === undefined ? null : toBatch(row);
  }

  /** Every batch of this SHA in this environment, newest first, reruns and crashed ones included. */
  async batchesAt(gitSha: string, environment: string): Promise<RenderBatch[]> {
    return this.#batchesAt(gitSha, environment, environmentKey("?2"));
  }

  /** As `batchesAt`, in any environment of this one's kind, which is what a commit's one status is read from. */
  async batchesOfKindAt(gitSha: string, environment: string): Promise<RenderBatch[]> {
    return this.#batchesAt(gitSha, environment, kindKeys("?2"));
  }

  async #batchesAt(gitSha: string, environment: string, environmentKeys: string): Promise<RenderBatch[]> {
    assertGitSha(gitSha);
    const rows = await this.#sql.run({
      sql: `SELECT ${BATCH_COLUMNS} FROM render_batches
WHERE commit_key = ${commitKey("?1")} AND environment_key IN (${environmentKeys})
ORDER BY started_at DESC, id DESC`,
      params: [gitSha, environment],
      idempotent: true,
    });
    return rows.map(toBatch);
  }

  /**
   * Gives a finished batch's renders their states, from image hashes alone, against the images of another
   * finished batch in an environment of this one's kind. Lists only what a reviewer needs unless told otherwise: see `Comparison`.
   */
  async compareWithBatch(batchId: string, baselineBatchId: string, { includeUnchanged = false }: CompareOptions = {}): Promise<Comparison> {
    // One request, which is all a comparison shorter than a page needs.
    const [batchRows, baselineRows, unchangedRows, firstCompared, firstRemoved] =
      (await this.#sql.batch([
        { sql: SELECT_BATCH, params: [batchId], idempotent: true },
        { sql: `SELECT ${NAMED_BATCH_KEY} AS batch_key`, params: [batchId, baselineBatchId], idempotent: true },
        { sql: AGAINST_BATCH.unchangedCount, params: [batchId, baselineBatchId], idempotent: true },
        comparedPage(AGAINST_BATCH, batchId, baselineBatchId, START, includeUnchanged),
        removedPage(AGAINST_BATCH, batchId, baselineBatchId, START),
      ])) as [SqlRow[], SqlRow[], SqlRow[], SqlRow[], SqlRow[]];

    const batch = finishedBatch(batchRows, batchId);
    if (baselineRows[0]!.batch_key === null) {
      throw new BatchError("no-baseline-batch", `${baselineBatchId} isn't a finished batch in an environment that can be compared with ${batch.environment}`);
    }
    return this.#againstBatch(batch, baselineBatchId, unchangedRows, firstCompared, firstRemoved, includeUnchanged);
  }

  /**
   * As `compareWithBatch`, against the batch's base as `approvedSinceReached` finds it: what the batch differs in from
   * the default branch it reaches. Null if it reaches no batch of that branch. One request, for a comparison shorter than a page.
   */
  async compareWithBaseReached(batchId: string, defaultBranch: string): Promise<{ readonly base: RenderBatch; readonly comparison: Comparison } | null> {
    const [batchRows, baseRows, unchangedRows, firstCompared, firstRemoved] =
      (await this.#sql.batch([
        { sql: SELECT_BATCH, params: [batchId], idempotent: true },
        { sql: BASE_REACHED, params: [batchId, defaultBranch], idempotent: true },
        { sql: AGAINST_BASE_REACHED.unchangedCount, params: [batchId, defaultBranch], idempotent: true },
        comparedPage(AGAINST_BASE_REACHED, batchId, defaultBranch, START, false),
        removedPage(AGAINST_BASE_REACHED, batchId, defaultBranch, START),
      ])) as [SqlRow[], SqlRow[], SqlRow[], SqlRow[], SqlRow[]];

    const batch = finishedBatch(batchRows, batchId);
    if (baseRows[0] === undefined) return null;
    const base = toBatch(baseRows[0]);
    // Any later page names the base the first found, so a batch finished meanwhile can't change it partway.
    return { base, comparison: await this.#againstBatch(batch, base.id, unchangedRows, firstCompared, firstRemoved, false) };
  }

  /** A comparison from its first page of each, reading any more against the finished batch named. */
  async #againstBatch(batch: RenderBatch, baselineBatchId: string, unchangedRows: readonly SqlRow[], firstCompared: readonly SqlRow[], firstRemoved: readonly SqlRow[], includeUnchanged: boolean): Promise<Comparison> {
    const compared = await this.#remainingPages(firstCompared, (after) => comparedPage(AGAINST_BATCH, batch.id, baselineBatchId, after, includeUnchanged));
    const removed = await this.#remainingPages(firstRemoved, (after) => removedPage(AGAINST_BATCH, batch.id, baselineBatchId, after));
    return {
      batch,
      renders: [
        ...compared
          .map((row): ComparedRender => {
            const imageHash = row.image_hash as string | null;
            const goldenHash = row.golden_hash as string | null;
            const failure = row.failure as string | null;
            const state = stateOf(imageHash, goldenHash, failure);
            return { story: row.story as string, state, imageHash, goldenHash, failure, decision: state === "failed" ? null : decisionOf(row) };
          })
          .sort(byStory),
        ...removed
          .map((row): ComparedRender => ({ story: row.story as string, state: "removed", imageHash: null, goldenHash: row.golden_hash as string, failure: null, decision: decisionOf(row) }))
          .sort(byStory),
      ],
      unchangedCount: unchangedRows[0]!.total as number,
    };
  }

  /**
   * Compares a batch with these decisions, from `decisionsAt`: for each story, the image of the newest
   * approval among them. Approvals made on this very batch aren't what it's compared with, or a story
   * would read as unchanged the moment someone approved it, but later batches do see them. Taking
   * the decisions lets a caller read them once for many batches. See `docs/specs/renders.md` -> Approvals.
   */
  async compareFromHistory(batchId: string, decisions: readonly PlacedDecision[], options?: CompareOptions): Promise<Comparison> {
    const { batch, rendered } = await this.#renderedOf(batchId, await this.#sql.batch(withRenders(batchId)));
    return compareWithApprovals(batch, rendered, decisions, options);
  }

  /** As `compareFromHistory`, with what the batch's commit reaches by `recordCommits`, for a store with no Git to ask. One request when both renders and decisions are shorter than a page. */
  async compareReached(batchId: string, options?: CompareOptions): Promise<Comparison> {
    const { batch, rendered, alongside: [decisionRows] } = await this.#renderedOf(batchId, await this.#sql.batch(withRenders(batchId, [decisionsReached(batchId)])));
    return compareWithApprovals(batch, rendered, await this.#forComparison(batch, rendered, batchId, decisionRows!), options);
  }

  /** The finished batch and its renders in story order, from what `withRenders` read, with the rows of what it read alongside. */
  async #renderedOf(batchId: string, [batchRows, ...rest]: readonly SqlRow[][]): Promise<{ readonly batch: RenderBatch; readonly rendered: readonly RenderedStory[]; readonly alongside: readonly SqlRow[][] }> {
    const batch = finishedBatch(batchRows!, batchId);
    const rows = await this.#remainingPages(rest.at(-1)!, (after) => rendersPage(batchId, after));
    return {
      batch,
      rendered: rows.map((row) => ({ story: row.story as string, imageHash: row.image_hash as string | null, failure: row.failure as string | null })).sort(byStory),
      alongside: rest.slice(0, -1),
    };
  }

  /**
   * The base a batch is told apart from, as `compareReached` knows it: the newest batch of the default branch
   * its commit reaches, and what was approved as of there. See `docs/specs/renders.md` -> Approved since a base.
   */
  async approvedSinceReached(batchId: string, defaultBranch: string): Promise<ApprovedSince & { readonly current: Comparison }> {
    const { batch, rendered, alongside: [decisionRows, baseRows] } = await this.#renderedOf(
      batchId,
      await this.#sql.batch(withRenders(batchId, [decisionsReached(batchId), { sql: BASE_REACHED, params: [batchId, defaultBranch], idempotent: true }])),
    );
    const base = baseRows![0] === undefined ? null : toBatch(baseRows![0]);
    const decisions = await this.#forComparison(batch, rendered, batchId, decisionRows!);
    const baseDecisions = base === null ? [] : await this.#forComparison(batch, rendered, base.id);
    const current = compareWithApprovals(batch, rendered, decisions);
    return { base, current, renders: approvedSinceBase(current, rendered, decisions, baseDecisions) };
  }

  /**
   * The newest batch of a branch at any of these commits, other than a batch's own, for a store told what's reachable.
   * That commit may be one this store has never heard of, as a remote is asked for the base of a commit not yet pushed.
   * `exactly` takes only one in the very environment, for a caller that would refuse another of its kind.
   */
  async baseAmong(branch: string, { environment, gitSha }: Pick<RenderBatch, "environment" | "gitSha">, commits: readonly string[], { exactly = false }: { readonly exactly?: boolean } = {}): Promise<RenderBatch | null> {
    const [row] = await this.#sql.run({ sql: exactly ? BASE_AMONG_EXACTLY : BASE_AMONG, params: [branch, environment, gitSha, JSON.stringify(commits)], idempotent: true });
    return row === undefined ? null : toBatch(row);
  }

  /** As `approvedSinceReached`, with decisions from `decisionsAt`, for a caller with Git. */
  async approvedSinceFromHistory(batchId: string, decisions: readonly PlacedDecision[], baseDecisions: readonly PlacedDecision[]): Promise<ApprovedSince["renders"]> {
    const { batch, rendered } = await this.#renderedOf(batchId, await this.#sql.batch(withRenders(batchId)));
    return approvedSinceBase(compareWithApprovals(batch, rendered, decisions), rendered, decisions, baseDecisions);
  }

  /** As `approvedSinceReached`, but with the base's images and not its approvals: what the batch changed since its base, approved or not. */
  async sinceBaseReached(batchId: string, defaultBranch: string): Promise<SinceBase> {
    // Two requests at once, rather than finding the base and then comparing with it.
    const [found, rows] = await Promise.all([this.compareWithBaseReached(batchId, defaultBranch), this.#sql.batch(withRenders(batchId, [decisionsReached(batchId)]))]);
    if (found === null) return { base: null, renders: [] };
    const { batch, rendered, alongside: [decisionRows] } = await this.#renderedOf(batchId, rows);
    const decisions = await this.#forComparison(batch, rendered, batchId, decisionRows!);
    const approvals = compareWithApprovals(batch, rendered, decisions, { includeUnchanged: true });
    return { base: found.base, renders: changedSinceBase(found.comparison, approvals, decisions, found.base) };
  }

  /** As `sinceBaseReached`, for a caller with Git, who found the base and the decisions history reaches. */
  async sinceBaseFromHistory(batchId: string, base: RenderBatch, decisions: readonly PlacedDecision[]): Promise<SinceBase["renders"]> {
    const [againstBase, approvals] = await Promise.all([this.compareWithBatch(batchId, base.id), this.compareFromHistory(batchId, decisions, { includeUnchanged: true })]);
    return changedSinceBase(againstBase, approvals, decisions, base);
  }

  /** A page can come with the batch's first renders, in the same request. */
  async *#decisionPages(read: (after?: SqlRow) => SqlStatement, first?: readonly SqlRow[]) {
    let page = first ?? (await this.#sql.run(read()));
    while (page.length > 0) {
      yield page.map(toReachedDecision);
      if (page.length < ROWS_PER_PAGE) return;
      page = await this.#sql.run(read(page.at(-1)!));
    }
  }

  /** For a fixed batch only two rows per story can matter. Keep the newest approval made on
   * another batch and the newest decision on the current image (or removal). Even when reading
   * the base's history, the batch left out is the one being compared, not the base. */
  async #forComparison(batch: RenderBatch, rendered: readonly RenderedStory[], from: string, first?: readonly SqlRow[]) {
    const images = new Map(rendered.map(({ story, imageHash }) => [story, imageHash]));
    const references = new Map<string, PlacedDecision>();
    const current = new Map<string, PlacedDecision>();
    const take = (map: Map<string, PlacedDecision>, row: PlacedDecision) => {
      const held = map.get(row.story);
      if (held === undefined || newestFirst(row, held) < 0) map.set(row.story, row);
    };
    for await (const page of this.#decisionPages((after) => decisionsReached(from, after), first)) {
      for (const row of page) {
        if (row.decision === "approved" && row.batchId !== batch.id) take(references, row);
        if (row.imageHash === (images.get(row.story) ?? null)) take(current, row);
      }
    }
    // When a current approval is itself the reference, both maps hold the same object.
    return [...new Set([...references.values(), ...current.values()])];
  }

  /** Every decision made at these commits, in any environment of this one's kind. The whole commit list is one parameter per page. */
  async decisionsAt(environment: string, commits: readonly string[]): Promise<readonly ReachedDecision[]> {
    const decisions: ReachedDecision[] = [];
    for await (const page of this.#decisionPages(decisionsAtPage(environment, commits))) decisions.push(...page);
    return decisions;
  }

  /** Same as decisionsThatCount(await decisionsAt(...)), without holding discarded history. */
  async decisionsForSync(environment: string, commits: readonly string[]): Promise<readonly ReachedDecision[]> {
    const kept = new Map<string, ReachedDecision[]>();
    for await (const page of this.#decisionPages(decisionsAtPage(environment, commits))) {
      for (const [story, rows] of decisionsByStory(page)) {
        const previous = kept.get(story);
        kept.set(story, throughSecondApproval(previous === undefined ? rows : previous.concat(rows).sort(newestFirst)));
      }
    }
    return [...kept.values()].flat();
  }

  /** Says which commits came before which, for a store with no Git to ask. Sending one again changes nothing. */
  async recordCommits(commits: readonly { readonly sha: string; readonly parents: readonly string[] }[]): Promise<void> {
    for (const { sha, parents } of commits) [sha, ...parents].forEach(assertGitSha);
    const edges = commits.flatMap(({ sha, parents }) => parents.map((parent) => [sha, parent]));
    const statements: SqlStatement[] = [
      ...nameStatements("commits", commits.flatMap(({ sha, parents }) => [sha, ...parents])),
      ...chunks(edges, NAMES_PER_STATEMENT).map((group) => ({
        sql: `INSERT INTO commit_parents(commit_key, parent_key)
SELECT c.key, p.key FROM json_each(?1) j
CROSS JOIN commits c ON c.sha_bytes = unhex(json_extract(j.value, '$[0]'))
CROSS JOIN commits p ON p.sha_bytes = unhex(json_extract(j.value, '$[1]'))
WHERE true ON CONFLICT(commit_key, parent_key) DO NOTHING`,
        params: [JSON.stringify(group)],
        idempotent: true,
      })),
    ];
    for (const group of chunks(statements, STATEMENTS_PER_REQUEST)) await this.#sql.batch(group);
  }

  /**
   * The newest finished batch in an environment of this one's kind at each commit whose history reaches this one, by
   * `recordCommits`, up to `limit` of them, newest first. Never one at this commit itself.
   */
  async batchesReaching(gitSha: string, environment: string, limit: number): Promise<RenderBatch[]> {
    return this.batchesAffected([gitSha], environment, limit, gitSha);
  }

  /** Newest finished batch per changed commit or descendant, sharing one limit across the whole sync. */
  async batchesAffected(commits: readonly string[], environment: string, limit: number, alreadyPosted?: string): Promise<RenderBatch[]> {
    commits.forEach(assertGitSha);
    if (commits.length === 0) return [];
    const rows = await this.#sql.run({ sql: BATCHES_REACHING, params: [JSON.stringify(commits), environment, limit, alreadyPosted ?? ""], idempotent: true });
    return rows.map(toBatch);
  }

  /** The newest finished batch here, as `batchesAt` orders them, on this branch if one is given, or null. */
  async newestFinished(branch?: string): Promise<RenderBatch | null> {
    return this.#newestFinished(branch, "");
  }

  /** As `newestFinished`, but one of every story if there's one, since a filtered batch says nothing of the stories it left out. */
  async newestFinishedWhole(branch?: string): Promise<RenderBatch | null> {
    // Two lookups rather than ordering by the filter first, which no index serves.
    return (await this.#newestFinished(branch, " AND story_filter IS NULL")) ?? (await this.#newestFinished(branch, ""));
  }

  async #newestFinished(branch: string | undefined, also: string): Promise<RenderBatch | null> {
    const [row] = await this.#sql.run({
      sql: `SELECT ${BATCH_COLUMNS} FROM render_batches WHERE finished_at IS NOT NULL${branch === undefined ? "" : " AND branch = ?1"}${also} ORDER BY started_at DESC, id DESC LIMIT 1`,
      ...(branch === undefined ? {} : { params: [branch] }),
      idempotent: true,
    });
    return row === undefined ? null : toBatch(row);
  }

  /** The commits of a branch's batches between two times, which a rebase may have left out of its history. */
  async commitsOfBranch(branch: string, environment: string, since: number, until: number): Promise<readonly string[]> {
    const rows = await this.#sql.run({ sql: COMMITS_OF_BRANCH, params: [branch, environment, since, until], idempotent: true });
    return rows.map((row) => row.git_sha as string);
  }

  async #remainingPages(
    first: readonly SqlRow[],
    pageAfter: (after: string) => SqlStatement,
  ): Promise<SqlRow[]> {
    const rows = [...first];
    let page = first;
    while (page.length === ROWS_PER_PAGE) {
      page = await this.#sql.run(pageAfter(String(page[page.length - 1]!.story_key)));
      rows.push(...page);
    }
    return rows;
  }

  /**
   * Records a person's or agent's decision on these renders, now, at the commit of the batch it's
   * on. It holds for this name and this image hash, and for no other image. Each name, hash,
   * and commit keeps only its most recent decision.
   */
  async decide({ environment, decision, actor, renders, on }: DecisionRequest): Promise<void> {
    assertNamePart(environment, "environment");
    if (actor === "") throw new InputError("A decision must say who made it");
    assertGitSha(on.gitSha);
    assertBatchIdShape(on.batchId);
    if (renders.length === 0) return;
    for (const { story, imageHash } of renders) {
      assertNamePart(story, "story");
      if (imageHash !== null) assertImageHash(imageHash);
    }
    const at = this.#now();
    await this.#writeDecisions(environment, renders.map(({ story, imageHash }) => ({ story, imageHash, decision, actor, at, gitSha: on.gitSha, batchId: on.batchId })), UPSERT_DECISION);
  }

  /** A decision names an image held here, as a render does, so that it can hold that image's key. Refuses them all if any isn't. */
  async #writeDecisions(environment: string, decisions: readonly PlacedDecision[], upsert: string): Promise<void> {
    const missing = await missingHashes(this.#sql, "images", decisions.flatMap(({ imageHash }) => imageHash ?? []));
    if (missing.length > 0) throw new BatchError("unknown-image", `${missing.length} of these decisions are on images this store doesn't hold, so none were recorded`);
    const statements: SqlStatement[] = [
      ...nameStatements("environments", [environment]),
      ...nameStatements("commits", decisions.map(({ gitSha }) => gitSha)),
      ...nameStatements("actors", decisions.map(({ actor }) => actor)),
      ...nameStatements("stories", decisions.map(({ story }) => story)),
      ...chunks(decisions, DECISIONS_PER_STATEMENT).map((group) => ({
        sql: upsert,
        params: [environment, JSON.stringify(group.map(({ story, imageHash, gitSha, decision, at, actor, batchId }) => [
          story, imageHash, imageHash === null ? null : truncateHexHash(imageHash),
          gitSha, decision === "undone" ? 1 : 0, at, actor, batchId,
        ]))],
        idempotent: true,
      })),
    ];
    for (const group of chunks(statements, STATEMENTS_PER_REQUEST)) await this.#sql.batch(group);
  }

  /** A page of all a batch holds, for another store to take, in no order but its own. Unlike a comparison, it needs no baseline. */
  async readBatch(batchId: string, after = "", limit = ROWS_PER_PAGE): Promise<BatchPage> {
    const [batchRows, rows] = (await this.#sql.batch([
      { sql: SELECT_BATCH, params: [batchId], idempotent: true },
      { sql: READ_BATCH_PAGE, params: [batchId, after, limit + 1], idempotent: true },
    ])) as [SqlRow[], SqlRow[]];
    const batch = finishedBatch(batchRows, batchId);
    const page = rows.slice(0, limit);
    return {
      batch,
      renders: page.map((row) => ({
        story: row.story as string,
        ...(row.viewport_width === null ? {} : { viewport: viewportOf(row) }),
        ...(row.image_hash === null ? { failure: row.failure as string } : { imageHash: row.image_hash as string, ...(row.failure === null ? {} : { failure: row.failure as string }) }),
      })),
      next: rows.length > limit ? String(page.at(-1)!.story_key) : null,
    };
  }

  /**
   * Which commits a merge can change. Read before writing so a retry of the idempotent write
   * can't lose a notification. A concurrent winner can only cause an extra refresh.
   */
  async commitsChangedBy(environment: string, incoming: readonly PlacedDecision[]): Promise<string[]> {
    const commits = [...new Set(incoming.map(({ gitSha }) => gitSha))];
    if (commits.length === 0) return [];
    const key = ({ gitSha, story, imageHash }: PlacedDecision) => JSON.stringify([gitSha, story, imageHash]);
    const wanted = new Set(incoming.map(key));
    const held = new Map<string, PlacedDecision>();
    for await (const page of this.#decisionPages(decisionsAtPage(environment, commits))) {
      for (const row of page) {
        const id = key(row);
        // A merge writes to this environment alone.
        if (row.environment === environment && wanted.has(id)) held.set(id, row);
      }
    }
    const changed = new Set<string>();
    for (const row of incoming) {
      const previous = held.get(key(row));
      if (previous === undefined || newestFirst(row, previous) < 0) changed.add(row.gitSha);
    }
    return [...changed];
  }

  /**
   * Takes decisions from another store. For one name, hash, and commit the latest wins, and at the
   * same moment an undo does, so two stores reach one verdict whichever order they hear
   * in. Who made it travels with it, and isn't compared, so sending a decision back to where
   * it came from can't change whose it is. Each must name an image this store holds.
   */
  async mergeDecisions(environment: string, decisions: readonly PlacedDecision[]): Promise<void> {
    assertNamePart(environment, "environment");
    if (decisions.length === 0) return;
    for (const { story, imageHash, actor, gitSha, batchId } of decisions) {
      assertNamePart(story, "story");
      if (imageHash !== null) assertImageHash(imageHash);
      assertGitSha(gitSha);
      assertBatchIdShape(batchId);
      if (actor === "") throw new InputError("A decision must say who made it");
    }
    await this.#writeDecisions(environment, decisions, MERGE_DECISION);
  }
}

// Before every story, whose key is never 0. A page's end is otherwise only ever a story key, as text.
const START = "";

/** As a comparison lists them, whatever order a story first came to this store in. */
const byStory = (a: { readonly story: string }, b: { readonly story: string }) => (a.story < b.story ? -1 : a.story > b.story ? 1 : 0);

function finishedBatch(rows: readonly SqlRow[], batchId: string): RenderBatch {
  const [row] = rows;
  if (row === undefined) throw new BatchError("unknown-batch", `No batch ${batchId}`);
  const batch = toBatch(row);
  if (batch.status === "recording") throw new BatchError("batch-not-finished", `Batch ${batchId} is still recording, so what it lacks can't be told from what was removed`);
  return batch;
}

function assertBatchIdShape(batchId: string): void {
  if (!isBatchId(batchId)) throw new InputError(`A decision's batch must be a batch ID, got ${JSON.stringify(batchId)}`);
}

const viewportOf = (row: SqlRow): Viewport => ({ width: row.viewport_width as number, height: row.viewport_height as number });

function toBatch(row: SqlRow): RenderBatch {
  const failedCount = row.failed_count as number | null;
  const finishedAt = row.finished_at as number | null;
  return {
    id: uuidFromHex(row.id_hex as string),
    gitSha: row.git_sha as string,
    environment: row.environment as string,
    status: finishedAt === null ? "recording" : failedCount === 0 ? "complete" : "failed",
    startedAt: row.started_at as number,
    finishedAt,
    failedCount,
    dirty: row.dirty === 1,
    storyFilter: row.story_filter === null ? null : (JSON.parse(row.story_filter as string) as StoryFilter),
    reusedFromBatch: row.reused_hex === null ? null : uuidFromHex(row.reused_hex as string),
    scale: row.scale as number,
    viewport: viewportOf(row),
    branch: row.branch as string | null,
  };
}

function uuidFromHex(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const toReachedDecision = (row: SqlRow): ReachedDecision => ({
  environment: row.environment as string,
  story: row.story as string,
  imageHash: row.image_hash as string | null,
  decision: row.decision as DecisionKind,
  actor: row.actor as string,
  at: row.decided_at as number,
  batchId: uuidFromHex(row.batch_hex as string),
  gitSha: row.git_sha as string,
});

// The same order as `newestDecisionOn` and the merge rule (`docs/specs/renders.md` -> Decisions). A UUID's text sorts as its bytes do.
const descending = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
const newestFirst = (a: PlacedDecision, b: PlacedDecision) =>
  b.at - a.at || b.decision.localeCompare(a.decision) || descending(a.batchId, b.batchId) || descending(a.gitSha, b.gitSha) || descending(a.imageHash ?? "", b.imageHash ?? "");

/**
 * What another store needs of these decisions to compare the same way: each story's, newest first, back
 * through its newest approval of another batch or image than its newest approval's. That one, since an
 * approval made on a batch isn't what that batch is compared with. Anything older can't change what a
 * story reads as, so its images needn't be fetched.
 */
export function decisionsThatCount<T extends PlacedDecision>(decisions: readonly T[]): readonly T[] {
  return [...decisionsByStory(decisions).values()].flatMap(throughSecondApproval);
}

/** One approval held under two environments of a kind counts once, as a store that merges by the environment asked for may hold it. */
function throughSecondApproval<T extends PlacedDecision>(list: T[]): T[] {
  const newest = list.find(({ decision }) => decision === "approved");
  const end = list.findIndex(({ decision, batchId, imageHash }) => decision === "approved" && (batchId !== newest!.batchId || imageHash !== newest!.imageHash));
  return end === -1 ? list : list.slice(0, end + 1);
}

/** Each story's decisions, newest first. */
function decisionsByStory<T extends PlacedDecision>(decisions: readonly T[]): Map<string, T[]> {
  const byStory = new Map<string, T[]>();
  for (const decision of decisions) {
    const list = byStory.get(decision.story);
    if (list === undefined) byStory.set(decision.story, [decision]);
    else list.push(decision);
  }
  for (const list of byStory.values()) list.sort(newestFirst);
  return byStory;
}

interface RenderedStory {
  readonly story: string;
  readonly imageHash: string | null;
  readonly failure: string | null;
}

/** What a story is compared with: its newest approval, leaving out any made on the batch being compared. */
const newestApproval = (decisionsOf: ReadonlyMap<string, readonly PlacedDecision[]>, story: string, batchId: string) =>
  decisionsOf.get(story)?.find((decision) => decision.decision === "approved" && decision.batchId !== batchId);

/**
 * A batch's renders against the approvals that history reaches. Pure, since this is the rule. A
 * story's reference is the image of its newest approval, leaving out any made on this batch. A
 * decision counts for an image if it's newer than that approval, so an image approved long ago
 * and since replaced asks again if a change brings it back.
 */
export function compareWithApprovals(
  batch: RenderBatch,
  rendered: readonly RenderedStory[],
  decisions: readonly PlacedDecision[],
  { includeUnchanged = false }: CompareOptions = {},
): Comparison {
  const decisionsOf = decisionsByStory(decisions);

  const referenceOf = (story: string) => newestApproval(decisionsOf, story, batch.id);
  /** What's been said about this image since the reference, if anything has. */
  const decisionOn = (story: string, imageHash: string | null, referenceAt: number): Decision | null => {
    const found = decisionsOf.get(story)?.find((decision) => decision.imageHash === imageHash && decision.at >= referenceAt);
    return found === undefined ? null : { decision: found.decision, actor: found.actor, at: found.at };
  };

  const compared: ComparedRender[] = [];
  let unchangedCount = 0;
  for (const { story, imageHash, failure } of rendered) {
    const reference = referenceOf(story);
    const goldenHash = reference?.imageHash ?? null;
    const state = stateOf(imageHash, goldenHash, failure);
    if (state === "unchanged") unchangedCount += 1;
    if (state === "unchanged" && !includeUnchanged) continue;
    compared.push({ story, state, imageHash, goldenHash, ...(goldenHash === null ? {} : { goldenBatchId: reference!.batchId }), failure, decision: state === "failed" ? null : decisionOn(story, imageHash, reference?.at ?? 0) });
  }

  const here = new Set(rendered.map(({ story }) => story));
  const removed: ComparedRender[] = [];
  for (const story of [...decisionsOf.keys()].sort()) {
    if (here.has(story)) continue;
    const reference = referenceOf(story);
    if (reference === undefined || reference.imageHash === null) continue;
    removed.push({ story, state: "removed", imageHash: null, goldenHash: reference.imageHash, goldenBatchId: reference.batchId, failure: null, decision: decisionOn(story, null, reference.at) });
  }
  return { batch, renders: [...compared, ...removed], unchangedCount };
}

/**
 * The stories a batch has nothing to say about now, because of an approval the base doesn't reach. Each is
 * as the base's approvals compare it, which is how a change stays visible once it's what's approved.
 */
export function approvedSinceBase(current: Comparison, rendered: readonly RenderedStory[], decisions: readonly PlacedDecision[], baseDecisions: readonly PlacedDecision[]): ApprovedSince["renders"] {
  const { batch } = current;
  const stillDiffers = new Set(current.renders.map(({ story }) => story));
  const decisionsOf = decisionsByStory(decisions);
  return compareWithApprovals(batch, rendered, baseDecisions).renders.flatMap((render) => {
    const approval = newestApproval(decisionsOf, render.story, batch.id);
    if (stillDiffers.has(render.story) || approval === undefined) return [];
    const { decision, actor, at, batchId: approvedIn } = approval;
    return [{ ...render, decision: { decision, actor, at }, approvedIn }];
  });
}

/**
 * What differs from the base, each with the decision approvals have on exactly its image, whatever its state
 * against them, so a change approved earlier still says so. `approvals` must list unchanged renders too, and
 * compare with `decisions`.
 */
export function changedSinceBase(againstBase: Comparison, approvals: Comparison, decisions: readonly PlacedDecision[], base: RenderBatch): SinceBase["renders"] {
  const { batch } = againstBase;
  const approvalOf = new Map(approvals.renders.map((render) => [render.story, render]));
  const decisionsOf = decisionsByStory(decisions);
  const leftOut = leftOutByFilter(batch, againstBase.renders);
  return againstBase.renders.flatMap((render) => {
    if (render.state === "unchanged" || leftOut.has(render)) return [];
    const approved = approvalOf.get(render.story);
    // Approvals list nothing for a story that's gone once that's approved on another batch, which is then its newest approval.
    const gone = approved === undefined ? newestApproval(decisionsOf, render.story, batch.id) : undefined;
    if (gone !== undefined) return [{ ...render, goldenBatchId: base.id, decision: { decision: gone.decision, actor: gone.actor, at: gone.at }, approvedIn: gone.batchId }];
    const same = approved !== undefined && approved.imageHash === render.imageHash;
    return [
      {
        ...render,
        goldenBatchId: base.id,
        decision: same && render.state !== "failed" ? approved.decision : null,
        approvedIn: same && approved.state === "unchanged" ? (approved.goldenBatchId ?? null) : null,
      },
    ];
  });
}

const stateOf = (imageHash: string | null, goldenHash: string | null, failure: string | null): RenderState =>
  failure !== null || imageHash === null ? "failed" : goldenHash === null ? "added" : imageHash === goldenHash ? "unchanged" : "changed";

/** The decision `newestDecisionOn` joined to a row, if it found one. */
const decisionOf = (row: SqlRow): Decision | null =>
  row.decision === null ? null : { decision: row.decision as DecisionKind, actor: row.actor as string, at: row.decided_at as number };

function assertGitSha(gitSha: string): void {
  if (!GIT_SHA.test(gitSha)) throw new InputError(`Not a full lowercase Git SHA: ${JSON.stringify(gitSha)}`);
}

// NUL is refused because stores needn't agree on where such a string ends.
function assertNamePart(part: string, what: string): void {
  if (part === "" || part.includes("\0")) throw new InputError(`A render's ${what} must be non-empty with no NUL: ${JSON.stringify(part)}`);
}

export function assertViewport({ width, height }: Viewport): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) throw new InputError(`A viewport must be positive whole numbers, got ${width}x${height}`);
}

/**
 * Everything a batch is told when it begins, as its row binds it, so that what's written is what tells a
 * different batch under the same ID. Sql binds no nulls, so an empty string stands for one.
 */
const batchFacts = ({ id, gitSha, environment, startedAt, dirty, storyFilter, reusedFromBatch, scale, viewport, branch }: ReceivedBatch): SqlParam[] =>
  [id, gitSha, environment, startedAt, dirty ? 1 : 0, storyFilter === null ? "" : JSON.stringify(storyFilter), reusedFromBatch ?? "", scale, branch ?? "", viewport.width, viewport.height];

function insertBatchStatements(batch: ReceivedBatch): SqlStatement[] {
  const { gitSha, environment, scale, viewport } = batch;
  assertGitSha(gitSha);
  assertNamePart(environment, "environment");
  if (!Number.isFinite(scale) || scale <= 0) throw new InputError(`A batch's scale must be a positive number, got ${scale}`);
  assertViewport(viewport);
  return [
    ...nameStatements("commits", [gitSha]),
    ...nameStatements("environments", [environment]),
    {
      sql: `INSERT INTO render_batches(id, commit_key, environment_key, started_at, dirty, story_filter, reused_from_batch, scale, branch, viewport_width, viewport_height)
VALUES (${uuidBytes("?1")}, ${commitKey("?2")}, ${environmentKey("?3")}, CAST(?4 AS INTEGER), CAST(?5 AS INTEGER), NULLIF(?6, ''), ${uuidBytes("NULLIF(?7, '')")}, ?8, NULLIF(?9, ''), CAST(?10 AS INTEGER), CAST(?11 AS INTEGER))
ON CONFLICT(id) DO NOTHING`,
      params: batchFacts(batch),
      idempotent: true,
    },
  ];
}

/** A story's newest render across some batches, and the batch it's from. */
export interface StoryRender<BatchLike> {
  readonly batch: BatchLike;
  readonly row: ComparedRender;
}

/**
 * Each story's newest render, across batches given newest first, reading only until each of `stories`
 * has one, since a comparison isn't free, and most batches at a commit are partial. With no `stories`,
 * it reads them all. A batch that left a story out reads as having removed it, which says nothing about
 * that story, so it's taken from an older batch.
 */
export async function newestRenders<BatchLike>(
  batches: readonly BatchLike[],
  rowsOf: (batch: BatchLike) => Promise<readonly ComparedRender[]>,
  stories?: ReadonlySet<string>,
): Promise<Map<string, StoryRender<BatchLike>>> {
  const renders = new Map<string, StoryRender<BatchLike>>();
  const wanted = stories?.size ?? Number.POSITIVE_INFINITY;
  let found = 0;
  for (const batch of batches) {
    if (found >= wanted) break;
    for (const row of await rowsOf(batch)) {
      if (row.state === "removed" || renders.has(row.story) || (stories !== undefined && !stories.has(row.story))) continue;
      renders.set(row.story, { batch, row });
      found += 1;
    }
  }
  return renders;
}
