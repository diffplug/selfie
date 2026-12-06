import type { ComparedRender } from "./api.ts";

// A story that's gone and a new one with the very same image read as one story renamed. Only for
// saying so: to the store they're still one removed and one added, each with a decision of its own.

type ComparedRow = Pick<ComparedRender, "story" | "state" | "imageHash" | "goldenHash">;

const wordsOf = (story: string) => new Set(story.split(/-+/));

/** Each added story that took over from a removed one, with what it was, one to one. */
export function findRenames(rows: readonly ComparedRow[]): ReadonlyMap<string, string> {
  const removedByImage = new Map<string, string[]>();
  for (const { state, story, goldenHash } of rows) {
    if (state === "removed" && goldenHash !== null) removedByImage.set(goldenHash, [...(removedByImage.get(goldenHash) ?? []), story]);
  }
  const candidates = rows.flatMap(({ state, story, imageHash }) => {
    if (state !== "added" || imageHash === null) return [];
    const words = wordsOf(story);
    return (removedByImage.get(imageHash) ?? []).map((from) => ({ to: story, from, closeness: [...wordsOf(from)].filter((word) => words.has(word)).length }));
  });
  // Closest first, by how many words the two story IDs share, then by name, so the same rows always pair the same way.
  candidates.sort((a, b) => b.closeness - a.closeness || a.to.localeCompare(b.to) || a.from.localeCompare(b.from));
  const renames = new Map<string, string>();
  const taken = new Set<string>();
  for (const { to, from } of candidates) {
    if (renames.has(to) || taken.has(from)) continue;
    renames.set(to, from);
    taken.add(from);
  }
  return renames;
}
