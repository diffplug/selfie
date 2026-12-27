// The secrets a bearer token is compared with. Who a person is, `login.ts` says, and what they may do, GitHub does.
// See docs/specs/access.md -> Who can do what.

import { timingSafeEqual } from "hono/utils/buffer";

/** What a decision synced with the writer's token records as its decider. */
export const WRITER = "nedtwigg";

/** Compares digests, so how long this takes says nothing about how much of a guess was right. Nothing matches a secret that was never set. */
export const sameSecret = async (given: string, secret: string | undefined): Promise<boolean> => !!secret && timingSafeEqual(given, secret);
