// Keeping a file in Backblaze B2, which nothing holding this service's own credentials can delete it from. By B2's own
// API, since its S3 one needs every request signed. See docs/specs/cloud.md -> Nightly copies.
const DAY_MS = 24 * 60 * 60 * 1000;
/** How long the bucket's own default must lock each file for, less a day for clocks that differ. */
const LOCKED_MS = 29 * DAY_MS;
/** What's held in memory at once. B2 takes parts of 5 MB and up, and any size in the last. */
const PART_BYTES = 8 * 1024 * 1024;
const TRIES = 4;

export interface B2Config {
  readonly keyId: string;
  readonly key: string;
  readonly bucketId: string;
  readonly fetch?: typeof fetch;
  readonly wait?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly partBytes?: number;
}

/** B2 said no. Its code and status, and never its message, which can name a file. */
export class B2Error extends Error {
  readonly status: number;
  constructor(what: string, status: number, code: string) {
    super(`B2 answered ${status} ${code} to ${what}`);
    this.status = status;
  }
}

interface Session {
  readonly token: string;
  readonly api: string;
}
interface UploadTo {
  readonly uploadUrl: string;
  readonly authorizationToken: string;
}
interface Kept {
  readonly fileRetention?: { readonly value?: { readonly mode: string | null; readonly retainUntilTimestamp: number | null } | null };
}

const sha1 = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-1", bytes as Uint8Array<ArrayBuffer>)), (byte) => byte.toString(16).padStart(2, "0")).join("");

async function answered<T>(what: string, response: Response): Promise<T> {
  if (response.ok) return (await response.json()) as T;
  const { code } = (await response.json().catch(() => ({}))) as { code?: unknown };
  throw new B2Error(what, response.status, typeof code === "string" && /^[a-z_]{1,40}$/.test(code) ? code : "");
}

export function b2({ keyId, key, bucketId, fetch: send = fetch, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now, partBytes = PART_BYTES }: B2Config) {
  const begin = async (): Promise<Session> => {
    const { authorizationToken, apiInfo } = await answered<{ authorizationToken: string; apiInfo: { storageApi: { apiUrl: string } } }>(
      "signing in",
      await send("https://api.backblazeb2.com/b2api/v3/b2_authorize_account", { headers: { authorization: `Basic ${btoa(`${keyId}:${key}`)}` } }),
    );
    return { token: authorizationToken, api: apiInfo.storageApi.apiUrl };
  };
  const call = async <T>({ token, api }: Session, name: string, body: object) =>
    answered<T>(name, await send(`${api}/b2api/v3/${name}`, { method: "POST", headers: { authorization: token }, body: JSON.stringify(body) }));

  /** A new place to send it for each try, as B2 asks for once one has failed. */
  const upload = async <T>(what: string, bytes: Uint8Array, where: () => Promise<UploadTo>, headers: Record<string, string>): Promise<{ sha: string; answer: T }> => {
    const sha = await sha1(bytes);
    for (let tries = 1; ; tries++) {
      try {
        const { uploadUrl, authorizationToken } = await where();
        const response = await send(uploadUrl, { method: "POST", headers: { ...headers, authorization: authorizationToken, "x-bz-content-sha1": sha }, body: bytes as Uint8Array<ArrayBuffer> });
        return { sha, answer: await answered<T>(what, response) };
      } catch (error) {
        const refused = error instanceof B2Error && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status);
        if (refused || tries === TRIES) throw error;
        await wait(1000 * 2 ** tries);
      }
    }
  };

  return {
    /** Keeps what a stream gives under a name, and says its size. Throws if it isn't whole, or isn't locked. */
    async put(name: string, contents: ReadableStream<Uint8Array>): Promise<number> {
      const session = await begin();
      const parts = inParts(contents, partBytes);
      const { value: first } = await parts.next();
      const second = await parts.next();
      let kept: Kept;
      let size = first!.length;
      if (second.done) {
        const headers = { "x-bz-file-name": name.split("/").map(encodeURIComponent).join("/"), "content-type": "application/gzip" };
        kept = (await upload<Kept>("b2_upload_file", first!, () => call(session, "b2_get_upload_url", { bucketId }), headers)).answer;
      } else {
        const { fileId } = await call<{ fileId: string }>(session, "b2_start_large_file", { bucketId, fileName: name, contentType: "application/gzip" });
        try {
          const partSha1Array: string[] = [];
          const sendPart = async (bytes: Uint8Array) => {
            const headers = { "x-bz-part-number": String(partSha1Array.length + 1) };
            partSha1Array.push((await upload("b2_upload_part", bytes, () => call(session, "b2_get_upload_part_url", { fileId }), headers)).sha);
          };
          await sendPart(first!);
          size += second.value.length;
          await sendPart(second.value);
          for await (const part of parts) {
            size += part.length;
            await sendPart(part);
          }
          kept = await call<Kept>(session, "b2_finish_large_file", { fileId, partSha1Array });
        } catch (error) {
          await call(session, "b2_cancel_large_file", { fileId }).catch(() => undefined);
          throw error;
        }
      }
      const lock = kept.fileRetention?.value;
      if (lock?.mode !== "compliance" || (lock.retainUntilTimestamp ?? 0) < now() + LOCKED_MS) throw new Error("B2 kept it, but not locked for 30 days: check the bucket's default retention");
      return size;
    },
  };
}

/** A stream in pieces of one size, but for the last, and always at least one. */
async function* inParts(stream: ReadableStream<Uint8Array>, size: number): AsyncGenerator<Uint8Array> {
  let part = new Uint8Array(size);
  let filled = 0;
  let any = false;
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (let at = 0; at < value.length; ) {
      if (filled === size) {
        yield part;
        any = true;
        part = new Uint8Array(size);
        filled = 0;
      }
      const taken = value.subarray(at, at + size - filled);
      part.set(taken, filled);
      filled += taken.length;
      at += taken.length;
    }
  }
  if (filled > 0 || !any) yield part.subarray(0, filled);
}
