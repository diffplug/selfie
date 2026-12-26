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
  type HeldDerived,
  type BatchView,
  type RenderProgress,
  type ReviewsView,
  type SessionView,
  type RenderRow,
  type StoriesView,
} from "../shared/api.ts";
import { BASE, isHosted } from "./base.ts";
import { answerOf, fetchBlob, RequestError } from "./request-error.ts";

export { mightPassLater, RequestError } from "./request-error.ts";

const UNREACHABLE = isHosted ? "Can't reach Selfie. Check your connection, and try again." : "Can't reach the Selfie server. Is selfie ui still running?";

/** An image's bytes from `imageUrl`, or a `RequestError` saying what the server answered. */
export const fetchImage = (url: string): Promise<Blob> => fetchBlob(url, UNREACHABLE);

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const { response, body: text } = await answerOf(`${BASE}/api${path}`, init, (answer) => answer.text(), UNREACHABLE);
  let body: T | ApiError | null = null;
  try {
    body = JSON.parse(text) as T | ApiError | null;
  } catch {
    // A whole answer that isn't the server's, as a proxy's page, which its status says all there is to say of.
  }
  if (!response.ok || body === null) {
    const error = (body as ApiError | null)?.error;
    throw new RequestError(error?.code ?? "bad-response", error?.message ?? `The server answered ${response.status}.`, error?.id ?? null, response.status);
  }
  return body as T;
}

const WRITE_HEADERS = { "Content-Type": "application/json", [REQUEST_HEADER]: REQUEST_HEADER_VALUE };

const send = <T>(method: "POST" | "PUT", path: string, body: unknown) => request<T>(path, { method, headers: WRITE_HEADERS, body: JSON.stringify(body) });
const post = <T>(path: string, body: unknown) => send<T>("POST", path, body);

const batchRoute = (batchId: string) => `/batches/${encodeURIComponent(batchId)}`;

export const fetchBatch = (batchId: string, signal: AbortSignal) => request<BatchView>(batchRoute(batchId), { signal });
export const fetchBatchContext = (batchId: string, signal: AbortSignal) => request<BatchContext>(`${batchRoute(batchId)}/context`, { signal });
export const fetchUnchanged = async (batchId: string, signal: AbortSignal) => (await request<{ rows: readonly RenderRow[] }>(`${batchRoute(batchId)}/unchanged`, { signal })).rows;

/**
 * What's kept under a tag of each pair, such as `DIFF_TAG`'s records, as the text it was sent as, for
 * `readRecord` to make sense of. A pair that isn't held is left out, and is the caller's to work out.
 * As many requests as `MAX_DERIVED_PAIRS` takes, at once. A server from before derived blobs has no
 * such route, and answers 404, which is the same as holding none.
 */
export async function fetchDerived(tag: string, pairs: readonly ImagePair[]): Promise<readonly HeldDerived[]> {
  const read = async (group: readonly ImagePair[]) => {
    try {
      return (await post<DerivedReadAnswer>("/derived/read", { tag, pairs: group } satisfies DerivedReadRequest)).held;
    } catch (error) {
      if (error instanceof RequestError && error.status === 404) return [];
      throw error;
    }
  };
  return (await Promise.all(chunks(pairs, MAX_DERIVED_PAIRS).map(read))).flat();
}

/** Keeps what this page worked out of a pair, as text, for any page after it. Only `selfie ui`'s server takes one. */
export const putDerived = ({ current, golden }: ImagePair, tag: string, text: string) =>
  request<{ readonly stored: true }>(`/derived/${current}/${golden}/${encodeURIComponent(tag)}`, { method: "PUT", headers: WRITE_HEADERS, body: text });

export const fetchApprovedSince = (batchId: string, signal: AbortSignal) => request<ApprovedSinceView>(`${batchRoute(batchId)}/approved-since`, { signal });
export const fetchSinceBase = (batchId: string, signal: AbortSignal) => request<SinceBaseView>(`${batchRoute(batchId)}/since-base`, { signal });

export const postDecision = (batchId: string, decision: DecisionKind, renders: readonly DecisionTarget[]) =>
  post<BatchView>(`${batchRoute(batchId)}/decisions`, { decision, renders });

export const fetchStories = (signal: AbortSignal) => request<StoriesView>("/stories", { signal });
export const fetchReviews = async (signal: AbortSignal) => (await request<{ readonly reviews: ReviewsView | null }>("/reviews", { signal })).reviews;
export const postRender = (stories: readonly string[]) => post<{ readonly batchId: string }>("/renders", { stories });
export const fetchRenderProgress = (signal: AbortSignal) => request<{ readonly progress: RenderProgress | null }>("/renders/progress", { signal });
/** The session, with what pages keep only if it isn't at the version `known`. */
export const fetchSession = (known: number | null) => request<SessionView>(known === null ? "/session" : `/session?version=${known}`);
export const putKept = (key: string, value: string | null) => send<{ readonly kept: true }>("PUT", `/kept/${encodeURIComponent(key)}`, { value });

export const imageUrl = (hash: string) => `${BASE}/api/images/${hash}`;

/** Keeps a capture of a live story as an image, and gives its hash. Only `selfie ui` keeps one. */
export const postCapture = async (png: Blob): Promise<string> => (await request<{ readonly imageHash: string }>("/captures", { method: "POST", headers: WRITE_HEADERS, body: png })).imageHash;
