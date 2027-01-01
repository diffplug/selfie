// What a GitHub Actions job says it is: a token GitHub signs for it, which names its repository, so a repository's CI
// needs no secret of ours. See docs/specs/access.md -> CI uploads.
import { decode, verify } from "hono/jwt";
import type { HonoJsonWebKey } from "hono/utils/jwt/jws";
import { UPLOAD_EVENTS } from "../shared/sync-api.ts";

const ISSUER = "https://token.actions.githubusercontent.com";
/** How long GitHub's keys are used before they're asked for again, and how soon they are for one that isn't among them, since anyone can name one. */
const KEYS_KEPT_MS = 60 * 60 * 1000;
const KEYS_AGAIN_MS = 60 * 1000;
const TIMEOUT_MS = 5000;

/** The repository a job is in. */
export interface JobRepository {
  /** Its numeric ID. */
  readonly id: string;
  /** What it was called when the token was made, or null if the token doesn't say. */
  readonly named: { readonly owner: string; readonly name: string } | null;
}

export interface ActionsTokens {
  /**
   * The repository whose job this token is, or null if it's no such token, or not one an upload may
   * use. Throws if GitHub's keys can't be read, which says nothing of the token.
   */
  repositoryOf(token: string): Promise<JobRepository | null>;
}

/** Of tokens made for `audience` alone, since one a job made for another service is that service's to take, and not ours. */
export function actionsTokens(audience: string, now: () => number = Date.now): ActionsTokens {
  // Only an answer is kept, and never the asking, since a request waiting on another's would wait forever if that one were canceled.
  let held: { readonly keys: ReadonlyMap<string, HonoJsonWebKey>; readonly asked: number } | null = null;
  const keyNamed = async (kid: string): Promise<HonoJsonWebKey | undefined> => {
    const age = held === null ? Infinity : now() - held.asked;
    const key = held?.keys.get(kid);
    if (age < (key === undefined ? KEYS_AGAIN_MS : KEYS_KEPT_MS)) return key;
    const asked = now();
    const response = await fetch(`${ISSUER}/.well-known/jwks`, { headers: { "user-agent": "selfie" }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`GitHub wouldn't give the keys it signs Actions tokens with: ${response.status}`);
    const { keys } = (await response.json()) as { keys: readonly HonoJsonWebKey[] };
    const usable = keys.filter(({ kid, kty, alg }) => typeof kid === "string" && kty === "RSA" && alg === "RS256");
    held = { keys: new Map(usable.map((key) => [key.kid!, key])), asked };
    return held.keys.get(kid);
  };

  return {
    async repositoryOf(token) {
      let kid: unknown;
      try {
        ({ kid } = decode(token).header as { kid?: unknown });
      } catch {
        return null;
      }
      if (typeof kid !== "string") return null;
      const key = await keyNamed(kid);
      if (key === undefined) return null;
      let claims: Record<string, unknown>;
      try {
        // Its times are checked below, where one that's missing fails too.
        claims = await verify(token, key, { alg: "RS256", iss: ISSUER, exp: false, nbf: false, iat: false });
      } catch {
        // Never what it threw, which has the token in it.
        return null;
      }
      const { aud, exp, nbf, repository_id: id, repository, event_name: event } = claims;
      const seconds = now() / 1000;
      if (aud !== audience || typeof exp !== "number" || exp <= seconds || typeof nbf !== "number" || nbf > seconds) return null;
      if (typeof id !== "string" || !/^\d+$/.test(id) || !UPLOAD_EVENTS.some((name) => name === event)) return null;
      // Each part goes in an address GitHub is asked at, so it's nothing but what GitHub lets a name be.
      const [, owner, name] = (typeof repository === "string" && /^([\w-]+)\/(?!\.{1,2}$)([\w.-]+)$/.exec(repository)) || [];
      return { id, named: owner === undefined || name === undefined ? null : { owner, name } };
    },
  };
}
