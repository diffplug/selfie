import type { Limits } from "./limits.ts";

/** A project this service hosts, as it's written down. */
export interface ListedProject {
  /** GitHub's permanent repository ID, which is also the project's D1 binding suffix and R2 prefix. */
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string;
  /** What it was called before, each a name under the same owner, or `owner/name`. */
  readonly formerNames?: readonly string[];
}

/** A listed project, and whether it's listed as private. */
export type WrittenListing = ListedProject & {
  /** It's in the secret, or the registry lists it as private, so it's private whatever GitHub says, and GitHub is never asked. */
  readonly listedPrivate?: boolean;
};

/** One in the registry. */
export type HostedListing = WrittenListing & {
  /** When it was added, so that one that's erased and then added again is never taken for the one before. */
  readonly addedAt?: string;
  /** The operator has paused its uploads. */
  readonly uploadsPaused?: boolean;
  /** Those it has of its own, in place of `LIMITS`. */
  readonly limits?: Partial<Limits>;
};

// This file is public, so a private repository is never named here: it goes in the `PRIVATE_PROJECTS` secret.
export const projects: readonly ListedProject[] = [
  { id: "1442175397", owner: "diffplug", defaultBranch: "main", name: "selfie", formerNames: ["selfie-hackathon"] },
  { id: "1445291541", owner: "diffplug", defaultBranch: "main", name: "selfie-sandbox" },
  { id: "1183663019", owner: "diffplug", defaultBranch: "main", name: "dormouse" },
  { id: "1447790929", owner: "diffplug", defaultBranch: "main", name: "pridm" },
];

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function isListed(value: unknown): value is ListedProject {
  const { id, owner, name, defaultBranch, formerNames } = (value ?? {}) as Record<string, unknown>;
  return isText(id) && /^\d+$/.test(id) && isText(owner) && isText(name) && isText(defaultBranch) && (formerNames === undefined || (Array.isArray(formerNames) && formerNames.every(isText)));
}

/** Whether a secret holds this ID, even one that can't be read. */
const mentions = (secret: string, id: string) => secret.match(/\d+/g)?.includes(id) ?? false;

/**
 * Every project hosted: those above, then those in the `PRIVATE_PROJECTS` secret, a JSON list of the same shape.
 * One that can't be read hosts none of its projects, even one that's above too, and the others carry on. The log never says what was in it.
 * One listed there is private, even if it's above too, and GitHub says which of the others are public.
 */
export function allProjects(secret: string | undefined): readonly WrittenListing[] {
  if (!secret) return projects;
  let hidden: unknown;
  try {
    hidden = JSON.parse(secret);
  } catch {
    hidden = null;
  }
  if (!Array.isArray(hidden) || !hidden.every(isListed)) {
    console.error("PRIVATE_PROJECTS isn't a JSON list of projects, each with an id, owner, name, and defaultBranch, so none of them is hosted.");
    // Nor one above that it mentions, which it may have been meant to make private.
    return projects.filter(({ id }) => !mentions(secret, id));
  }
  const listed = hidden.map((project) => ({ ...project, listedPrivate: true }));
  return [...projects.filter(({ id }) => !listed.some((project) => project.id === id)), ...listed];
}

/**
 * The project that last took a name, as its name now. GitHub gives a name to one repository at a time, and said that
 * this one had it then, so any other listed under it has been renamed or deleted since.
 */
export const newestNamed = <T extends { owner: string; name: string }>(longestNamedFirst: readonly T[], owner: string | undefined, name: string | undefined): T | undefined =>
  longestNamedFirst.findLast((project) => project.owner.toLowerCase() === owner?.toLowerCase() && project.name.toLowerCase() === name?.toLowerCase());

/**
 * Whether a repository's ID is written down with the Worker: above, or anywhere in the secret, even one that can't be
 * read. A registry row for one is never used, so it can't host what the secret was meant to make private.
 */
export function writtenDown(secret: string | undefined, id: string): boolean {
  return projects.some((project) => project.id === id) || (secret !== undefined && mentions(secret, id));
}

export function projectNamed<T extends { owner: string; name: string; formerNames?: readonly string[] }>(
  listed: readonly T[], owner?: string, name?: string,
): T | undefined {
  const asked = `${owner}/${name}`.toLowerCase();
  // The last, as the one that had a name most recently, which is where GitHub sends a former one too.
  return listed.findLast((p) => [p.name, ...(p.formerNames ?? [])].some((n) => (n.includes("/") ? n : `${p.owner}/${n}`).toLowerCase() === asked));
}
