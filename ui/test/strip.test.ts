import { describe, expect, test } from "vitest";
import type { RenderRow } from "../src/shared/api.ts";
import { lineOf, standingOf, windowAround, type Standing } from "../src/client/strip.ts";

const NONE: ReadonlySet<string> = new Set();
const render = (state: RenderRow["state"], decision: RenderRow["decision"] = null) => ({ state, decision });
const approved = { decision: "approved", actor: "me", at: 1 } as const;

test("how a story stands", () => {
  expect(standingOf("a--b", null, NONE)).toBe("none");
  expect(standingOf("a--b", render("unchanged"), NONE)).toBe("none");
  expect(standingOf("a--b", render("failed"), new Set(["a--b"]))).toBe("failed");
  expect(standingOf("a--b", render("changed"), NONE)).toBe("undecided");
  expect(standingOf("a--b", render("changed", { ...approved, decision: "undone" }), NONE)).toBe("undecided");
  expect(standingOf("a--b", render("removed", approved), NONE)).toBe("approved");
  expect(standingOf("a--b", render("changed"), new Set(["a--b"]))).toBe("rejected");
});

describe("a line", () => {
  test("covers every pixel once, in order", () => {
    const standings: Standing[] = Array.from({ length: 7 }, (_, index) => (index % 2 === 0 ? "approved" : "undecided"));
    const runs = lineOf(standings, 100);
    expect(runs.map(({ standing }) => standing)).toEqual(standings);
    expect(runs[0]!.from).toBe(0);
    expect(runs.at(-1)!.to).toBe(100);
    for (const [at, run] of runs.slice(1).entries()) expect(run.from).toBe(runs[at]!.to);
  });

  test("shows one story among many to a pixel, if it's the one that most needs someone", () => {
    const standings: Standing[] = Array.from({ length: 2000 }, () => "approved");
    standings[1234] = "rejected";
    standings[1235] = "undecided";
    expect(lineOf(standings, 500).filter(({ standing }) => standing === "rejected")).toEqual([{ standing: "rejected", from: 308, to: 309 }]);
    standings[1234] = "approved";
    expect(lineOf(standings, 500).some(({ standing }) => standing === "undecided")).toBe(true);
  });

  test("is nothing with no stories or no room", () => {
    expect(lineOf([], 100)).toEqual([]);
    expect(lineOf(["approved"], 0)).toEqual([]);
  });
});

test("the squares keep the story on screen in the middle, except near an end", () => {
  expect(windowAround(50, 5, 100)).toEqual([48, 53]);
  expect(windowAround(0, 5, 100)).toEqual([0, 5]);
  expect(windowAround(99, 5, 100)).toEqual([95, 100]);
  expect(windowAround(1, 5, 3)).toEqual([0, 3]);
  // Not in the list, as an unchanged story opened by its address.
  expect(windowAround(-1, 5, 100)).toEqual([0, 5]);
});
