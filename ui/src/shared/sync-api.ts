// What crosses between a store's client and the sync routes. Types and constants only, so the CLI can use them
// without loading the server. See docs/specs/sync.md.
import type { ImagePair, PlacedDecision, RecordedRender, RenderBatch } from "selfie-store";

export interface ProjectAccess {
  readonly view: boolean;
  readonly upload: boolean;
  readonly decide: boolean;
}

/**
 * What may have started a GitHub Actions job whose own token uploads: only what runs code that someone with write access
 * pushed, merged, or queued to merge. Not a pull request, whose code can be a fork's that nobody has accepted (`docs/specs/access.md` -> CI uploads).
 */
export const UPLOAD_EVENTS = ["push", "workflow_dispatch", "schedule", "merge_group", "repository_dispatch"] as const;

/** A batch's facts, as a sender states them. */
export type SentBatch = Omit<RenderBatch, "id" | "status" | "finishedAt" | "failedCount">;

/** A decision as a sender states it, which the server says who it's by. */
export type SentDecision = Omit<PlacedDecision, "actor">;

export interface SyncError {
  /** `id` is this one error's code, which the server logged it under. */
  readonly error: { readonly code: string; readonly message: string; readonly id?: string };
}

/**
 * The most of each a request may hold. A derived blob's bytes (`docs/specs/store.md` -> Derived blobs)
 * are about 9 times the largest `DiffRecord` measured. A JSON body that holds nothing longer than a hash or a
 * commit's SHA is at most `hashesBytes`, room for as many as a list takes, and any other at most `jsonBytes`.
 */
export const SYNC_LIMITS = {
  hashes: 500,
  renders: 1_000,
  decisions: 1_000,
  shas: 1_000,
  commits: 1_000,
  derivedBytes: 64 * 1024,
  hashesBytes: 128 * 1024,
  jsonBytes: 16 * 1024 * 1024,
} as const;

/**
 * What a store asks for to find a commit's base, which the remote may not have, by the commits its history
 * reaches, as for decisions (`docs/specs/renders.md` -> Approved since a base).
 */
export interface BaseRequest {
  readonly environment: string;
  /** The default branch, as a batch names the branch it was on. */
  readonly branch: string;
  /** The commit whose base it is, which is never its own. */
  readonly gitSha: string;
  /** Whether it takes a base from another environment of the kind. A CLI from before 0.6.0 leaves this out, and refuses one. */
  readonly anyOfKind?: boolean;
  /** Its history, at most `SYNC_LIMITS.shas`. */
  readonly commits: readonly string[];
}

/** What some commits reach, each with the environment it was made in, which a server older than that leaves out. */
export interface ReachedAnswer {
  readonly decisions: readonly (PlacedDecision & { readonly environment?: string })[];
}

export interface BaseAnswer {
  /** The finished batch, or null if those commits reach none. */
  readonly batch: RenderBatch | null;
}

/** A page of the pairs a batch's pages show that have no derived blob under a tag, and where the next starts, or null after the last. */
export interface NeededPairsPage {
  /** Those the page checked that have none, which may be none of them. */
  readonly pairs: readonly ImagePair[];
  readonly next: string | null;
}

/** A page of a finished batch's renders, and where the next starts, or null after the last. */
export interface RendersPage {
  /** The batch itself, on every page, so a store that knows only its ID can take it. */
  readonly batch: RenderBatch;
  readonly renders: readonly RecordedRender[];
  readonly next: string | null;
}
