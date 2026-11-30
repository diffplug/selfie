// What a request's failure says, on the page and in the differ's Web Worker alike, so it uses nothing
// only a page has.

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
