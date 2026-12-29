// What a registered project may record and store while Selfie is in beta, and what's said once it has. See docs/specs/cloud.md -> Limits.
import { initStoreSchema, Usage, type Sql, type Used } from "selfie-store";

export interface Limits {
  readonly rendersPerMonth: number;
  /** New ones, of any kind. */
  readonly filesPerMonth: number;
  readonly storedBytes: number;
  /** Of one file, as it's sent and kept. */
  readonly fileBytes: number;
}

const MB = 1_000_000;
const GB = 1_000 * MB;

/** Every project's, but for what its row in the registry says instead. */
export const LIMITS: Limits = { rendersPerMonth: 2_000_000, filesPerMonth: 1_000_000, storedBytes: 100 * GB, fileBytes: 10 * MB };
/** How far past its limits a batch that's already begun may take a project, so that it isn't left half recorded. */
const ALLOWANCE = { rendersPerMonth: 50_000, filesPerMonth: 50_000, storedBytes: 5 * GB } as const;

const inFull = (count: number) => count.toLocaleString("en-US");
export const sizeOf = (bytes: number) => (bytes >= GB ? `${Number((bytes / GB).toFixed(1))} GB` : `${Number((bytes / MB).toFixed(1))} MB`);
/** When what's counted by the month starts again, as "January 1". */
export const nextMonth = (now: number) => {
  const date = new Date(now);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
};

/** Which limit a project has reached, in at most the 140 characters a status can say, or null. */
function reached(used: Used, limits: Limits, now: number, past: { readonly [limit in keyof typeof ALLOWANCE]: number }): string | null {
  if (used.bytes >= limits.storedBytes + past.storedBytes) return `Uploads are paused: this project has stored its ${sizeOf(limits.storedBytes)}`;
  const monthly = (limit: number, what: string) => `Uploads are paused until ${nextMonth(now)}: this project has used its ${inFull(limit)} ${what} for the month`;
  if (used.renders >= limits.rendersPerMonth + past.rendersPerMonth) return monthly(limits.rendersPerMonth, "renders");
  if (used.files >= limits.filesPerMonth + past.filesPerMonth) return monthly(limits.filesPerMonth, "new files");
  return null;
}

/** Why a project takes no new batch, or null if it does. */
export const whyPaused = (used: Used, limits: Limits, pausedByOperator: boolean, now: number): string | null =>
  pausedByOperator ? "Uploads are paused: Selfie's operator has paused them for this project" : reached(used, limits, now, { rendersPerMonth: 0, filesPerMonth: 0, storedBytes: 0 });

/** Why it doesn't take even the rest of one it has begun, or null if it does. */
export const whyFull = (used: Used, limits: Limits, now: number): string | null => reached(used, limits, now, ALLOWANCE);

/** Everything a registered project's database holds. */
export async function initRegisteredSchema(sql: Sql): Promise<void> {
  await initStoreSchema(sql);
  await new Usage({ sql }).init();
}
