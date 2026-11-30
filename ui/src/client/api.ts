// Every request the page makes. Image URLs are built here too, so screens never spell out a route.
import {
  REQUEST_HEADER,
  REQUEST_HEADER_VALUE,
  type ApiError,
  type ApprovedSinceView,
  type SinceBaseView,
  type BatchContext,
  type DecisionKind,
  type DecisionTarget,
  type FeedbackView,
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

/**
 * What went wrong, in words a screen can show. `code` tells the cases apart, `id` is the code the server logged it under,
 * if it did, and `status` is what the server answered, if it did.
 */
export class RequestError extends Error {
  readonly code: string;
  readonly id: string | null;
  readonly status: number | null;

  constructor(code: string, message: string, id: string | null = null, status: number | null = null) {
    super(message);
    this.code = code;
    this.id = id;
    this.status = status;
  }
}

/** Whether asking again could work: the connection dropped, the server was busy, or something went wrong there. */
export const mightPassLater = (error: unknown) => error instanceof RequestError && (error.code === "unreachable" || error.status === 429 || (error.status ?? 0) >= 500);

/** Can't reach the server at all, said as wherever this page is running needs it said. */
export const unreachable = () => new RequestError("unreachable", isHosted ? "Can't reach Selfie. Check your connection, and try again." : "Can't reach the Selfie server. Is selfie ui still running?");

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}/api${path}`, init);
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw unreachable();
  }
  const body = (await response.json().catch(() => null)) as T | ApiError | null;
  if (!response.ok || body === null) {
    const error = (body as ApiError | null)?.error;
    throw new RequestError(error?.code ?? "bad-response", error?.message ?? `The server answered ${response.status}.`, error?.id ?? null, response.status);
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
