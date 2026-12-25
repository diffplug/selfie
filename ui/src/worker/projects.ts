/** A project this service hosts, as it's written down. */
export interface ListedProject {
  /** GitHub's permanent repository ID, which is also the project's D1 binding suffix and R2 prefix. */
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string;
  readonly formerNames?: readonly string[];
}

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

/**
 * Every project hosted: those above, then those in the `PRIVATE_PROJECTS` secret, a JSON list of the same shape.
 * One that can't be read hosts none of its projects, and the public ones carry on. The log never says what was in it.
 * Being listed there hides a name from this repository and nothing more: GitHub says which projects are private.
 */
export function allProjects(secret: string | undefined): readonly ListedProject[] {
  if (!secret) return projects;
  let hidden: unknown;
  try {
    hidden = JSON.parse(secret);
  } catch {
    hidden = null;
  }
  if (!Array.isArray(hidden) || !hidden.every(isListed)) {
    console.error("PRIVATE_PROJECTS isn't a JSON list of projects, each with an id, owner, name, and defaultBranch, so none of them is hosted.");
    return projects;
  }
  return [...projects, ...hidden];
}

export function projectNamed<T extends { owner: string; name: string; formerNames?: readonly string[] }>(
  listed: readonly T[], owner?: string, name?: string,
): T | undefined {
  return listed.find((p) => p.owner.toLowerCase() === owner?.toLowerCase() &&
    [p.name, ...(p.formerNames ?? [])].some((n) => n.toLowerCase() === name?.toLowerCase()));
}
