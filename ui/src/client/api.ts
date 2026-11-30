// Every request the page makes. Image URLs are built here too, so screens never spell out a route.
import { chunks, type ImagePair } from "selfie-store";
import {
  MAX_DERIVED_PAIRS,
  REQUEST_HEADER,
  REQUEST_HEADER_VALUE,
  type ApiError,
  type ApprovedSinceView,
  type SinceBaseView,
  type BatchContext,
  type DecisionKind,
  type DecisionTarget,
  type DerivedReadAnswer,
  type DerivedReadRequest,
  type FeedbackView,
  type HeldDerived,
  type NewNote,
  type PixelDiff,
  type BatchView,
  type RenderProgress,
  type ReviewsView,
  type SendVia,
  type RenderRow,
  type StoriesView,
} from "../shared/api.ts";
import { BASE, isHosted } from "./base.ts";

/** What went wrong, in words a screen can show. `code` tells the cases apart, and `id` is the code the server logged it under, if it did. */
export class RequestError extends Error {
  readonly code: string;
  readonly id: string | null;

  constructor(code: string, message: string, id: string | null = null) {
    super(message);
    this.code = code;
    this.id = id;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}/api${path}`, init);
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new RequestError("unreachable", isHosted ? "Can't reach Selfie. Check your connection, and try again." : "Can't reach the Selfie server. Is selfie ui still running?");
  }
  const body = (await response.json().catch(() => null)) as T | ApiError | null;
  if (!response.ok || body === null) {
    const error = (body as ApiError | null)?.error;
    throw new RequestError(error?.code ?? "bad-response", error?.message ?? `The server answered ${response.status}.`, error?.id ?? null);
  }
  return body as T;
}

const WRITE_HEADERS = { "Content-Type": "application/json", [REQUEST_HEADER]: REQUEST_HEADER_VALUE };

const post = <T>(path: string, body: unknown) => request<T>(path, { method: "POST", headers: WRITE_HEADERS, body: JSON.stringify(body) });

const batchRoute = (batchId: string) => `/batches/${encodeURIComponent(batchId)}`;

export const fetchBatch = (batchId: string, signal: AbortSignal) => request<BatchView>(batchRoute(batchId), { signal });
export const fetchBatchContext = (batchId: string, signal: AbortSignal) => request<BatchContext>(`/batches/${encodeURIComponent(batchId)}/context`, { signal });
export const fetchUnchanged = async (batchId: string) => (await request<{ rows: readonly RenderRow[] }>(`${batchRoute(batchId)}/unchanged`)).rows;
export const fetchDiff = (current: string, golden: string, signal: AbortSignal | null = null) => request<PixelDiff>(`/diffs/${current}/${golden}`, { signal });

/**
 * What's kept under a tag of each pair, such as `DIFF_TAG`'s records, as the text it was sent as, for
 * `readRecord` to make sense of. A pair that isn't held is left out, and is the caller's to work out.
 * As many requests as `MAX_DERIVED_PAIRS` takes, at once.
 */
export async function fetchDerived(tag: string, pairs: readonly ImagePair[], signal: AbortSignal | null = null): Promise<readonly HeldDerived[]> {
  const answers = await Promise.all(chunks(pairs, MAX_DERIVED_PAIRS).map((group) => request<DerivedReadAnswer>("/derived/read", { method: "POST", headers: WRITE_HEADERS, body: JSON.stringify({ tag, pairs: group } satisfies DerivedReadRequest), signal })));
  return answers.flatMap(({ held }) => held);
}

export const fetchApprovedSince = (batchId: string, signal: AbortSignal) => request<ApprovedSinceView>(`${batchRoute(batchId)}/approved-since`, { signal });
export const fetchSinceBase = (batchId: string, signal: AbortSignal) => request<SinceBaseView>(`${batchRoute(batchId)}/since-base`, { signal });

export const postDecision = (batchId: string, decision: DecisionKind, renders: readonly DecisionTarget[]) =>
  post<BatchView>(`${batchRoute(batchId)}/decisions`, { decision, renders });

export const fetchStories = (signal: AbortSignal) => request<StoriesView>("/stories", { signal });
export const fetchReviews = async (signal: AbortSignal) => (await request<{ readonly reviews: ReviewsView | null }>("/reviews", { signal })).reviews;
export const postRender = (stories: readonly string[]) => post<{ readonly batchId: string }>("/renders", { stories });
export const fetchRenderProgress = (signal: AbortSignal) => request<{ readonly progress: RenderProgress | null }>("/renders/progress", { signal });
export const fetchFeedback = (signal: AbortSignal) => request<FeedbackView>("/feedback", { signal });
export const postNote = (note: NewNote) => post<FeedbackView>("/notes", note);
export const postSendNotes = (via: SendVia) => post<{ readonly feedback: FeedbackView; readonly text: string }>("/notes/send", { via });
export const postAnswer = (id: number, text: string, batchId: string) => post<FeedbackView>(`/notes/${id}/answers`, { text, batchId });
export const postResolve = (id: number) => post<FeedbackView>(`/notes/${id}/resolve`, {});
export const deleteNote = (id: number) => request<FeedbackView>(`/notes/${id}`, { method: "DELETE", headers: WRITE_HEADERS });

export const imageUrl = (hash: string) => `${BASE}/api/images/${hash}`;
export const diffImageUrl = (current: string, golden: string) => `${BASE}/api/diffs/${current}/${golden}/image`;
