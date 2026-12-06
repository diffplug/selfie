// What a request's failure says, and an image's bytes, on the page and in the differ's Web Worker alike, so it
// uses nothing only a page has.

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

export const asRequestError = (error: unknown) => (error instanceof RequestError ? error : new RequestError("unexpected", error instanceof Error ? error.message : String(error)));

/** Whether asking again could work: the connection dropped, the server was busy, or something went wrong there. */
export const mightPassLater = (error: unknown) => error instanceof RequestError && (error.code === "unreachable" || error.status === 429 || (error.status ?? 0) >= 500);

/**
 * A server's answer with its body, as `read` takes it, or a `RequestError` saying in `unreachable`'s words that the
 * server couldn't be reached. An answer cut off before its body ended is one that never came.
 */
export async function answerOf<Body>(url: string, init: RequestInit | undefined, read: (response: Response) => Promise<Body>, unreachable: string): Promise<{ readonly response: Response; readonly body: Body }> {
  try {
    const response = await fetch(url, init);
    return { response, body: await read(response) };
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new RequestError("unreachable", unreachable);
  }
}

/** An image's bytes, or a `RequestError` saying what the server answered, or in `unreachable`'s words that it couldn't be reached. */
export async function fetchBlob(url: string, unreachable: string): Promise<Blob> {
  const { response, body } = await answerOf(url, undefined, (answer) => answer.blob(), unreachable);
  if (!response.ok) throw new RequestError("bad-response", `The server answered ${response.status} for ${url}.`, null, response.status);
  return body;
}
