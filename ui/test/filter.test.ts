import { describe, expect, test } from "vitest";
import { targetsOf, applyFilter, undecidedIn, filterQuery, matchingStories, navigationThrough, nextWaiting, NO_FILTER, parseFilter, readErrorFor, reuseRows, rowsFor, showQuery, decisionRowOf, inheritedFrom, withDecisionsOf } from "../src/client/filter.ts";
import { RequestError } from "../src/client/api.ts";
import { textForAgent } from "../src/client/keptNotes.ts";
import { batchLists, namesOf } from "../src/client/storyTree.ts";
import type { ApprovedRow, Note, PixelDiff, RenderRow, SinceBaseRow } from "../src/shared/api.ts";
import { isActedOn, isOnImageOf, notesKey, notesOf, pendingNotes, rejectedStories } from "../src/shared/notes.ts";

const row = (story: string, overrides: Partial<RenderRow> = {}): RenderRow => ({
  story,
  state: "changed",
  imageHash: "a".repeat(64),
  goldenHash: "b".repeat(64),
  failure: null,
  decision: null,
  goldenStorybookUrl: null,
  goldenViewport: null,
  ...overrides,
});

const approved = { decision: "approved", actor: "me", at: 1 } as const;
const stories = (rows: readonly RenderRow[]) => rows.map(({ story }) => story);

const rows = [
  row("button--large"),
  row("button--small", { decision: approved }),
  row("card--new", { state: "added", goldenHash: null }),
  row("gone", { state: "removed", imageHash: null }),
  row("broken", { state: "failed", imageHash: null, goldenHash: null, failure: "boom" }),
];

test("the page always sends both sides, including an absent reference or current image", () => {
  const current = "a".repeat(64);
  const golden = "b".repeat(64);
  expect(targetsOf([rows[0]!, rows[2]!, rows[3]!])).toEqual([
    { story: "button--large", imageHash: current, goldenHash: golden },
    { story: "card--new", imageHash: current, goldenHash: null },
    { story: "gone", imageHash: null, goldenHash: golden },
  ]);
});

test("each option shows what it names", () => {
  const show = (value: Parameters<typeof applyFilter>[1]["show"]) => stories(applyFilter(rows, { text: "", show: value }));
  expect(show("undecided")).toEqual(["button--large", "card--new", "gone"]);
  expect(show("approved")).toEqual(["button--small"]);
  expect(show("removed")).toEqual(["gone"]);
  expect(show("failed")).toEqual(["broken"]);
  expect(show("all")).toHaveLength(rows.length);
});

test("every word must appear, in any order, ignoring case", () => {
  expect(stories(applyFilter(rows, { text: "LARGE button", show: "all" }))).toEqual(["button--large"]);
  expect(applyFilter(rows, { text: "button nothing", show: "all" })).toEqual([]);
});

test("the text matches a story's title and name too, so Differences shows what the list beside it does", () => {
  const batch = { id: "r", startedAt: 1 } as never;
  const storyNames = [
    { story: "components-button--hover", title: "Components/Button", name: "Hover state" },
    { story: "design-system-date-picker--default", title: "Design System/Date Picker", name: "Default" },
  ];
  const changed = [row("components-button--hover"), row("design-system-date-picker--default"), row("components-card--plain")];
  const shown = (text: string, named = storyNames) => stories(applyFilter(changed, { text, show: "all" }, { names: namesOf(named) }));
  expect(shown("state")).toEqual(["components-button--hover"]);
  expect(shown("system/date")).toEqual(["design-system-date-picker--default"]);
  for (const named of [storyNames, []]) {
    for (const text of ["state", "system/date", "button", "HOVER components", "card plain", "nothing"]) {
      expect(shown(text, named), text).toEqual(matchingStories(batchLists({ batch, storyNames: named }, changed, changed, new Map()).stories, text).map(({ story }) => story));
    }
  }
});

test("a bulk approval targets only what still waits on a decision, which a removal can, and never what's already approved", () => {
  expect(stories(undecidedIn(rows))).toEqual(["button--large", "card--new", "gone"]);
  expect(undecidedIn(rows.map((each) => ({ ...each, decision: approved })))).toEqual([]);
});

test("neighbors skip what's filtered out, and survive the current story leaving the filter", () => {
  const shown = applyFilter(rows, { text: "", show: "undecided" });
  const neighbors = (story: string) => {
    const { previous, next } = navigationThrough(rows, shown, story, (to) => to, "");
    return { previous, next };
  };
  expect(neighbors("button--large")).toEqual({ previous: null, next: shown[1]!.story });
  // Approved a moment ago, so no longer shown, and next still means the one after it.
  expect(neighbors("button--small")).toEqual({ previous: shown[0]!.story, next: shown[1]!.story });
  expect(neighbors("card--new")).toEqual({ previous: shown[0]!.story, next: shown[2]!.story });
  expect(neighbors("gone")).toEqual({ previous: shown[1]!.story, next: null });
});

test("deciding goes to the next story that waits, past what's decided, and around to what was passed over", () => {
  const all = ["a", "b", "c", "d", "e"].map((story) => ({ story }));
  const next = (story: string, ...waiting: string[]) => nextWaiting(all, story, (each) => waiting.includes(each.story));
  expect(next("b", "a", "b", "e")).toBe("e");
  expect(next("e", "a", "b", "e")).toBe("a");
  // Still waiting itself, as it is until its decision is answered.
  expect(next("b", "b")).toBe(null);
  expect(next("not here", "c")).toBe("c");
});

test("a read keeps the objects of rows it didn't change, so only a changed row re-renders", () => {
  const next = rows.map((row) => ({ ...row }));
  next[0] = { ...next[0]!, decision: approved };
  next[1] = { ...next[1]!, decision: { ...approved, at: 2 } };
  const kept = reuseRows(rows, [...next, row("appeared")]);
  expect(kept[0]).toBe(next[0]);
  expect(kept[1]).toBe(next[1]);
  expect(kept.slice(2, rows.length)).toEqual(rows.slice(2));
  kept.slice(2, rows.length).forEach((same, index) => expect(same).toBe(rows[index + 2]));
  expect(kept[rows.length]!.story).toBe("appeared");
});

test("a filter survives the URL, and a bad one falls back", () => {
  expect(showQuery("failed")).toBe("?show=failed");
  expect(filterQuery(NO_FILTER)).toBe("");
  expect(parseFilter(filterQuery({ text: "a b&c", show: "approved" }))).toEqual({ text: "a b&c", show: "approved" });
  expect(parseFilter("?show=nonsense")).toEqual(NO_FILTER);
});

test("moved and spacing only is a changed row with nothing changed in it", () => {
  const stats = (changedPixels: number) => ({ changedPixels, hunks: [{ changedPixels }] }) as unknown as PixelDiff;
  const diffs: Record<string, PixelDiff> = { "only-moved": stats(0), "really-changed": stats(1), "new-story": stats(0) };
  const candidates = [row("only-moved"), row("really-changed"), row("record-not-had-yet"), row("new-story", { state: "added", goldenHash: null })];
  expect(stories(applyFilter(candidates, { text: "", show: "layout" }, { diffOf: ({ story }) => diffs[story] ?? null }))).toEqual(["only-moved"]);
  expect(parseFilter("?show=layout").show).toBe("layout");
});

test("what's read separately is null until it's been read, and otherwise a Show picks from what differs", () => {
  const differs = { story: "differs", state: "changed", decision: null } as RenderRow;
  const earlier = { story: "earlier", state: "changed", decision: { decision: "approved", actor: "a", at: 1 }, approvedIn: "elsewhere" } as ApprovedRow;
  const read = { unchanged: null, approvedSince: { base: null, rows: [earlier] }, sinceBase: null };
  expect(rowsFor("all", [differs], read)).toEqual([differs]);
  expect(rowsFor("unchanged", [differs], read)).toBeNull();
  expect(rowsFor("approved-earlier", [differs], read)).toEqual([earlier]);
  expect(rowsFor("approved-earlier", [differs], { unchanged: null, approvedSince: null, sinceBase: null })).toBeNull();
  expect(applyFilter([earlier], { text: "", show: "approved-earlier" })).toEqual([earlier]);
  expect(rowsFor("since-base", [differs], read)).toBeNull();
  expect(rowsFor("since-base", [differs], { ...read, sinceBase: { base: null, rows: [{ ...earlier, approvedIn: null }] } })).toHaveLength(1);
});

test("a Show that asks for what's read separately fails as that read did, and no other", () => {
  const [unchanged, approvedSince, sinceBase] = ["unchanged", "approved since", "since base"].map((what) => new RequestError("bad-response", `Reading what's ${what} was answered 503.`, null, 503));
  const failed = { readErrors: { unchanged: unchanged!, approvedSince: approvedSince!, sinceBase: sinceBase! } };
  expect(readErrorFor("unchanged", failed)).toBe(unchanged);
  expect(readErrorFor("approved-earlier", failed)).toBe(approvedSince);
  expect(readErrorFor("since-base", failed)).toBe(sinceBase);
  expect(readErrorFor("all", failed)).toBeNull();
  expect(readErrorFor("since-base", { readErrors: { ...failed.readErrors, sinceBase: null } })).toBeNull();
});

describe("what's changed since a base", () => {
  const own = { story: "own", state: "changed", imageHash: "h2", goldenHash: "h1", decision: null } as RenderRow;
  const inherited = { story: "inherited", state: "added", imageHash: "h3", goldenHash: null, decision: null } as RenderRow;
  const sinceOwn = { ...own, goldenHash: "h0", approvedIn: null } as SinceBaseRow;
  const earlier = { story: "earlier", state: "changed", imageHash: "h5", goldenHash: "h4", decision: { decision: "approved", actor: "a", at: 1 }, approvedIn: "b" } as SinceBaseRow;

  test("decides on the batch's own row for the very same image, and on nothing else", () => {
    expect(decisionRowOf(sinceOwn, [own, inherited])).toBe(own);
    expect(decisionRowOf({ ...sinceOwn, imageHash: "other" }, [own])).toBeNull();
    expect(decisionRowOf(earlier, [own, inherited])).toBeNull();
  });

  test("takes each decision from the batch's own rows, so deciding shows at once", () => {
    const decided = { ...own, decision: { decision: "approved", actor: "a", at: 2 } } as RenderRow;
    const [updated, untouched] = withDecisionsOf([sinceOwn, earlier], [decided]);
    expect(updated!.decision?.decision).toBe("approved");
    expect(untouched).toBe(earlier);
    expect(withDecisionsOf([sinceOwn], [own])[0]).toBe(sinceOwn);
  });

  test("calls inherited what differs from what's approved and not from the base", () => {
    expect(inheritedFrom({ base: {}, rows: [sinceOwn] }, [own, inherited])).toEqual([inherited]);
    expect(inheritedFrom({ base: null, rows: [] }, [own, inherited])).toBeNull();
  });
});

describe("rejections", () => {
  // On the story's own image, unless it says which the story had.
  const noteOn = (story: string, imageHash: string | null, at = 10, renderedHash = imageHash): Note => ({ id: 1, story, batchId: "b", imageHash, renderedHash, removed: false, box: null, text: "Too quiet.", at });
  const [A, B, C] = ["a".repeat(64), "b".repeat(64), "c".repeat(64)];
  const after = { startedAt: 20 };

  test("a story reads as rejected while a note is on its very image, and it isn't approved", () => {
    const notes = [noteOn("button--large", "a".repeat(64)), noteOn("button--small", "a".repeat(64)), noteOn("card--new", "c".repeat(64))];
    expect([...rejectedStories(notes, rows)]).toEqual(["button--large"]);
  });

  test("a removed story reads as rejected while a note written on its removal is on its golden", () => {
    // B is the removed story's golden, which its page shows as its image.
    const onRemoval = { ...noteOn("gone", B, 10, null), removed: true };
    expect([...rejectedStories([onRemoval], rows)]).toEqual(["gone"]);
    // Not by a note on its golden from while it had an image, nor by one with no image, as a story that failed has.
    expect([...rejectedStories([noteOn("gone", B, 10, A)], rows)]).toEqual([]);
    expect([...rejectedStories([noteOn("gone", null)], rows)]).toEqual([]);
    // Nor by one from while it failed with nothing rendered, which is on the same golden, since that page shows it too.
    expect([...rejectedStories([noteOn("gone", B, 10, null)], rows)]).toEqual([]);
  });

  test("a note on the golden of a story that failed with nothing rendered is on its image if written while it failed, and not on its removal", () => {
    // What the rejection window lists, since a failed story takes no decision, so never reads as rejected.
    const failed = row("broken", { state: "failed", imageHash: null, failure: "boom" });
    expect(isOnImageOf(noteOn("broken", B, 10, null), failed)).toBe(true);
    expect(isOnImageOf({ ...noteOn("broken", B, 10, null), removed: true }, failed)).toBe(false);
  });

  test("the list of every story reads one as rejected from its newest render, as its batch does", () => {
    const listed = (story: string, decision: RenderRow["decision"] = null) => ({ story, state: "changed" as const, decision, imageHash: A, goldenHash: null });
    const notes = [noteOn("button--large", A), noteOn("button--small", A), noteOn("card--new", B)];
    expect([...rejectedStories(notes, [listed("button--large"), listed("button--small", approved), listed("card--new")])]).toEqual(["button--large"]);
  });

  test("a note is acted on once a batch rendered after it has another image for its story", () => {
    const images = new Map<string, string | null>([
      ["changed", B],
      ["same", A],
    ]);
    const imageOf = (story: string) => images.get(story);
    expect(isActedOn(noteOn("changed", A), after, imageOf)).toBe(true);
    expect(isActedOn(noteOn("same", A), after, imageOf)).toBe(false);
    // A batch that says nothing of the story says nothing of the note, and one rendered first can't have acted on it.
    expect(isActedOn(noteOn("elsewhere", A), after, imageOf)).toBe(false);
    expect(isActedOn(noteOn("changed", A, 30), after, imageOf)).toBe(false);
    expect(pendingNotes([noteOn("changed", A), noteOn("same", A)], after, imageOf).map(({ story }) => story)).toEqual(["same"]);
    expect(pendingNotes([noteOn("changed", A)], null, imageOf)).toHaveLength(1);
  });

  test("a batch with no image of a note's story leaves it pending, whether the story's gone from it or failed", () => {
    // As a batch's rows have them: a removed story, and one that failed with nothing rendered, have no image.
    const images = new Map<string, string | null>([
      ["gone", null],
      ["failed", null],
      ["back", A],
    ]);
    const imageOf = (story: string) => images.get(story);
    expect(pendingNotes([noteOn("gone", A), noteOn("failed", A)], after, imageOf).map(({ story }) => story)).toEqual(["gone", "failed"]);
    // A note on a story with no image, which for one that's gone is on its golden, waits for the story to have one.
    expect(isActedOn(noteOn("gone", A, 10, null), after, imageOf)).toBe(false);
    expect(isActedOn(noteOn("failed", null), after, imageOf)).toBe(false);
    expect(isActedOn(noteOn("back", A, 10, null), after, imageOf)).toBe(true);
  });

  test("a note on a golden, or on the image an earlier note is on, is acted on by a new image of its story, and not by the story's own", () => {
    // The story had B, and the note is on A, its golden or the image it had when an earlier note was written.
    const onAnother = noteOn("button", A, 10, B);
    expect(isActedOn(onAnother, after, () => B)).toBe(false);
    expect(pendingNotes([onAnother], after, () => B)).toEqual([onAnother]);
    expect(isActedOn(onAnother, after, () => C)).toBe(true);
    // An agent that put the golden back changed the story's image.
    expect(isActedOn(onAnother, after, () => A)).toBe(true);
  });

  test("a note kept before notes held their story's image reads as written on the story's own, and one kept before they held `removed` as not on a removal", () => {
    const { renderedHash: _, removed: __, ...kept } = noteOn("button", A);
    expect(notesOf(JSON.stringify([kept]))).toEqual([noteOn("button", A)]);
    expect(notesOf(JSON.stringify([noteOn("gone", A, 10, null)]))).toEqual([noteOn("gone", A, 10, null)]);
    expect(notesOf(JSON.stringify([{ ...noteOn("gone", A, 10, null), removed: true }]))).toEqual([{ ...noteOn("gone", A, 10, null), removed: true }]);
  });

  test("one rejected waits on the agent: out of what needs a decision, and of what's approved in bulk", () => {
    const rejected = new Set(["button--large"]);
    expect(stories(applyFilter(rows, { text: "", show: "undecided" }, { rejected }))).toEqual(["card--new", "gone"]);
    expect(stories(applyFilter(rows, { text: "", show: "rejected" }, { rejected }))).toEqual(["button--large"]);
    expect(stories(undecidedIn(rows, rejected))).toEqual(["card--new", "gone"]);
  });

  test("the cloud's text names each batch to pull, and each image by its hash, never a link to an image", () => {
    const notes: Note[] = [
      { ...noteOn("button--large", "a".repeat(64)), box: { x: 1, y: 2, width: 3, height: 4 } },
      { ...noteOn("broken", null), id: 2, batchId: "c", text: "Fix this first." },
    ];
    const text = textForAgent(notes, { folder: "diffplug/selfie", remote: "https://app.selfie.dev" });
    expect(text).toContain("of diffplug/selfie, as 2 notes,");
    expect(text).toContain("`npx selfie.dev pull --remote https://app.selfie.dev <batch>`");
    expect(text).toContain(`Render batch b:\n\nNote 1, on button--large, image ${"a".repeat(64)}, in the box 3×4 at 1, 2:\nToo quiet.`);
    expect(text).toContain("Render batch c:\n\nNote 2, on broken, which has no image:\nFix this first.");
    expect(text).toContain(`npx selfie.dev image ${"a".repeat(64)} --box 1,2,3,4 --remote https://app.selfie.dev`);
    expect(text.match(/npx selfie\.dev image /g)).toHaveLength(1);
    expect(text).not.toContain("/api/images/");
  });

  test("a note on a previous reference exports that image, independently of the rendered one", () => {
    const golden = "f".repeat(64);
    const rendered = "a".repeat(64);
    const note = { ...noteOn("button", golden), renderedHash: rendered };
    const text = textForAgent([note], { folder: "selfie", remote: null });
    expect(text).toContain(`npx selfie.dev image ${golden}`);
    expect(text).not.toContain(rendered);
    expect(text).not.toContain("--box");
  });

  test("a local page's text names the folder, and each batch to review there, with no remote", () => {
    const text = textForAgent([noteOn("button--large", "a".repeat(64))], { folder: "selfie", remote: null });
    expect(text).toContain("in the folder `selfie`, as 1 note,");
    expect(text).toContain("`npx selfie.dev review <batch>`");
    expect(text).not.toContain("npx selfie.dev pull");
    expect(text).not.toContain("--remote");
    expect(text).toContain(`npx selfie.dev image ${"a".repeat(64)}`);
    expect(text).toContain("npx selfie.dev render --build");
    expect(text).toContain(`Render batch b:\n\nNote 1, on button--large, image ${"a".repeat(64)}:\nToo quiet.`);
  });
});

describe("where notes are kept", () => {
  const sha = "a".repeat(40);

  test("in the cloud, one pull request's, by its branch, so another's agent never gets them", () => {
    const onePull = notesKey("/acme/web", { branch: "fix-header", gitSha: sha });
    expect(notesKey("/acme/web", { branch: "fix-header", gitSha: "b".repeat(40) })).toBe(onePull);
    expect(notesKey("/acme/web", { branch: "new-footer", gitSha: sha })).not.toBe(onePull);
    expect(notesKey("/acme/other", { branch: "fix-header", gitSha: sha })).not.toBe(onePull);
  });

  test("in the cloud with no branch, its commit's, apart from any branch", () => {
    expect(notesKey("/acme/web", { branch: null, gitSha: sha })).not.toBe(notesKey("/acme/web", { branch: null, gitSha: "b".repeat(40) }));
    expect(notesKey("/acme/web", { branch: null, gitSha: sha })).not.toBe(notesKey("/acme/web", { branch: sha, gitSha: sha }));
  });

  test("on someone's own machine, its branch's, under its project's scope, in the cloud's shape", () => {
    expect(notesKey("github-com-acme-web-1a2b3c4d", { branch: "fix-header", gitSha: sha })).toBe("selfie:notes:github-com-acme-web-1a2b3c4d:branch:fix-header");
    expect(notesKey("/acme/web", { branch: "fix-header", gitSha: sha })).toBe("selfie:notes:/acme/web:branch:fix-header");
  });
});
