// GitHub's permanent repository ID is also the project's D1 binding suffix and R2 prefix.
export const projects = [
  { id: "1442175397", owner: "diffplug", defaultBranch: "main", name: "selfie", formerNames: ["selfie-hackathon"] },
  { id: "1445291541", owner: "diffplug", defaultBranch: "main", name: "selfie-sandbox" },
  { id: "1183663019", owner: "diffplug", defaultBranch: "main", name: "dormouse" },
  { id: "1447790929", owner: "diffplug", defaultBranch: "main", name: "pridm" },
] as const;

export function projectNamed<T extends { owner: string; name: string; formerNames?: readonly string[] }>(
  listed: readonly T[], owner?: string, name?: string,
): T | undefined {
  return listed.find((p) => p.owner.toLowerCase() === owner?.toLowerCase() &&
    [p.name, ...(p.formerNames ?? [])].some((n) => n.toLowerCase() === name?.toLowerCase()));
}
