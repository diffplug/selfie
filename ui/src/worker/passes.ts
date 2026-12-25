// Short-lived proof that an access check passed, for where the check itself can't run each time: a kept built
// Storybook's origin, which no session cookie reaches, and a page's hundreds of images, which would each ask
// the auth adapter. See docs/specs/access.md -> Private projects.
import { timingSafeEqual } from "hono/utils/buffer";

export interface Passes {
  /** A pass for exactly this subject, good until `until`, a time in milliseconds. Safe in a path or a cookie. */
  issue(subject: string, until: number): Promise<string>;
  /** Whether a pass is this subject's, and still good. One that was never issued for it is `invalid`, whatever time it gives. */
  check(pass: string, subject: string, now: number): Promise<"good" | "expired" | "invalid">;
}

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const hmacKey = (bytes: Uint8Array<ArrayBuffer> | ArrayBuffer) => crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);

/** Passes for one purpose. Each purpose has a key of its own, made from the secret, so no pass, nor anything else the secret signs, is good for another. */
export function passes(secret: string, purpose: string): Passes {
  // Anyone could sign with a key made from nothing.
  if (!secret) throw new Error("There's no secret to sign passes with");
  const mac = async (text: string) => {
    const root = await hmacKey(encoder.encode(secret));
    const key = await hmacKey(await crypto.subtle.sign("HMAC", root, encoder.encode(`selfie pass: ${purpose}`)));
    return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(text)));
  };
  const signed = (subject: string, until: string) => mac(`${until}\n${subject}`);
  return {
    issue: async (subject, until) => `${until}-${await signed(subject, String(until))}`,
    async check(pass, subject, now) {
      const [, until, given] = /^(\d{1,15})-([0-9a-f]{64})$/.exec(pass) ?? [];
      if (until === undefined || given === undefined || !(await timingSafeEqual(given, await signed(subject, until)))) return "invalid";
      return Number(until) > now ? "good" : "expired";
    },
  };
}
