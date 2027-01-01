// `useCrosscuts` itself, under React with no page, with a server that refuses one pair's record, and
// pixels handed over as the store has them, where a browser would decode them, as slowly as a test says.
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { imageHashOf, type RawImage } from "selfie-store";
import { expect, test, vi } from "vitest";
import type { RenderRow } from "../src/shared/api.ts";
import type { Comparable } from "../src/shared/crosscuts.ts";
import { recordOf } from "../src/shared/derived.ts";
import { useCrosscuts, type CrosscutState } from "../src/client/crosscuts.ts";
import { kept } from "../src/client/kept.ts";
import { pairOfRow, records } from "../src/client/records.ts";

import * as differ from "../src/client/differ.ts";

const platform = vi.hoisted(() => ({ hosted: false }));
vi.mock("../src/client/base.ts", async (original) => ({
  ...(await original<object>()),
  get isHosted() { return platform.hosted; },
}));

const images = vi.hoisted(() => new Map<string, unknown>());
/** Until this settles, no image is decoded. */
const decoding = vi.hoisted(() => ({ held: null as Promise<void> | null }));
vi.mock("../src/client/pixels.ts", async (original) => ({
  ...(await original<object>()),
  pixelsOf: async (_url: string, hash: string) => {
    await decoding.held;
    return images.get(hash);
  },
}));

const SIZE = 60;
/** A gray page, with a 6×6 square of one level for each of these. */
function page(...squares: readonly { readonly x: number; readonly y: number; readonly level: number }[]): RawImage {
  const pixels = new Uint8Array(SIZE * SIZE * 3).fill(200);
  for (const { x, y: top, level } of squares) for (let y = top; y < top + 6; y++) pixels.fill(level, (y * SIZE + x) * 3, (y * SIZE + x + 6) * 3);
  return { width: SIZE, height: SIZE, pixels };
}

const golden = page();

/** A changed story, and the record of its pair. */
async function changed(story: string, current: RawImage) {
  const [imageHash, goldenHash] = await Promise.all([imageHashOf(current), imageHashOf(golden)]);
  images.set(imageHash, current).set(goldenHash, golden);
  const row = { story, state: "changed", imageHash, goldenHash, failure: null, decision: null, goldenStorybookUrl: null, goldenViewport: null } as Comparable;
  return { row, record: await recordOf(current, golden) };
}

/** React with no page: a hook draws nothing, so all its root needs is a document to listen on. */
function hookOf(rows: readonly RenderRow[], batchId = "batch") {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("HTMLIFrameElement", class {});
  const root = createRoot({ nodeType: 9, addEventListener: () => undefined } as unknown as Document);
  let state!: CrosscutState;
  const Probe = ({ rows }: { readonly rows: readonly RenderRow[] }) => {
    state = useCrosscuts(batchId, rows, true, true, 12);
    return null;
  };
  const render = (next: readonly RenderRow[]) => root.render(createElement(Probe, { rows: next }));
  render(rows);
  return { now: () => state, render };
}

const offered = ({ offers }: CrosscutState) => offers.map(({ examples }) => examples.map(({ story, near }) => (near ? `${story}, near` : story)));

test("what's offered is what one finished look found, and a record that comes later is looked at by itself", async () => {
  // The same square in three stories, wherever it is, and within a level of it in a fourth.
  const a = await changed("a", page({ x: 5, y: 5, level: 50 }));
  const b = await changed("b", page({ x: 30, y: 10, level: 50 }));
  const fits = await changed("fits", page({ x: 12, y: 40, level: 51 }));
  const late = await changed("late", page({ x: 44, y: 44, level: 50 }));
  for (const { row, record } of [a, b, fits]) records.hold(pairOfRow(row), record);
  // The server keeps none of the last pair's record, and then refuses, as it does for good.
  let refuse!: () => void;
  vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (refuse = () => resolve(new Response("{}", { status: 400 })))));
  const rows = [a, b, fits, late].map(({ row }) => row);
  // Every read of the batch, on focus or after a decision, gives a new list of the same rows.
  const readAgain = () => hook.render([...rows]);

  const hook = hookOf(rows);
  await vi.waitFor(() => expect(refuse).toBeDefined());
  readAgain();
  // Three of four records in, of the 90 percent that reading them is.
  await vi.waitFor(() => expect(hook.now().progress).toBe(68));
  expect(offered(hook.now())).toEqual([]);

  refuse();
  await vi.waitFor(() => expect(hook.now().progress).toBeNull());
  expect(offered(hook.now())).toEqual([["a", "b", "fits, near"]]);
  expect(hook.now().missed).toBe(1);

  // As the story's own page has it once it asks again.
  records.hold(pairOfRow(late.row), late.record);
  readAgain();
  await vi.waitFor(() => expect(offered(hook.now())).toEqual([["a", "b", "late", "fits, near"]]));
  expect(hook.now().missed).toBe(0);

  const [offer] = hook.now().offers;
  hook.now().accept(offer!);
  expect(JSON.parse(kept.get("selfie:accepted-deltas:batch")!)).toEqual([a.record.keys[0], fits.record.keys[0]]);
});

test("two hunks that go together in every story are one offer, accepted and undone as one", async () => {
  // Two squares 12 pixels apart, which is as close as the differ still cuts, and where they are differs by story.
  const pair = (x: number, y: number) => page({ x, y, level: 130 }, { x: x + 18, y, level: 140 });
  const a = await changed("a", pair(5, 5));
  const b = await changed("b", pair(20, 30));
  expect(a.record.keys).toHaveLength(2);
  for (const { row, record } of [a, b]) records.hold(pairOfRow(row), record);
  const hook = hookOf([a.row, b.row], "bundled");
  await vi.waitFor(() => expect(offered(hook.now())).toEqual([["a", "b"]]));

  const [offer] = hook.now().offers;
  expect(hook.now().finishes(offer!).map(({ story }) => story)).toEqual(["a", "b"]);
  hook.now().accept(offer!);
  await vi.waitFor(() => expect(hook.now().offers).toEqual([]));
  expect(new Set(JSON.parse(kept.get("selfie:accepted-deltas:bundled")!))).toEqual(new Set(a.record.keys));
  expect(hook.now().taken).toHaveLength(1);

  hook.now().undo(hook.now().taken[0]!);
  await vi.waitFor(() => expect(offered(hook.now())).toEqual([["a", "b"]]));
  expect(hook.now().taken).toEqual([]);
});

test("a record that comes while a look runs waits for it to finish, and is looked at then", async () => {
  // A square of its own level, so what the test before accepted isn't this one.
  const square = (x: number, y: number) => page({ x, y, level: 90 });
  const a = await changed("a", square(5, 5));
  const b = await changed("b", square(30, 10));
  const fits = await changed("fits", page({ x: 12, y: 40, level: 91 }));
  const seen = await changed("seen", square(44, 44));
  const later = await changed("later", square(20, 25));
  for (const { row, record } of [a, b, fits, seen]) records.hold(pairOfRow(row), record);
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 400 }));
  // Every look asks twice for each pair's record ahead: all at once, and then a few at a time.
  const asked = vi.spyOn(records, "recordOf");
  const looks = () => asked.mock.calls.filter(([pair, options]) => pair.current === a.row.imageHash && options?.ahead === true).length / 2;

  const hook = hookOf([a, b, fits, seen, later].map(({ row }) => row), "while-a-look-runs");
  // What's offered, since progress is null too before the first look starts, and only a finished look offers anything.
  await vi.waitFor(() => expect(offered(hook.now())).toEqual([["a", "b", "seen", "fits, near"]]));
  expect(hook.now().progress).toBeNull();
  expect(hook.now().missed).toBe(1);

  // `b` is decided, so the next look grows crosscuts again, and decoding for that waits.
  let decode!: () => void;
  decoding.held = new Promise((resolve) => (decode = resolve));
  hook.render([a, fits, seen, later].map(({ row }) => row));
  await vi.waitFor(() => expect(hook.now().progress).toBe(90));
  records.hold(pairOfRow(later.row), later.record);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(looks()).toBe(2);
  expect(hook.now().progress).toBe(90);

  // It finishes without the record, which neither look had, and the one after has it.
  decode();
  decoding.held = null;
  await vi.waitFor(() => expect(offered(hook.now())).toEqual([["a", "seen", "later", "fits, near"]]));
  expect(hook.now().missed).toBe(0);
  expect(looks()).toBe(3);
  asked.mockRestore();
});

test("a hosted crosscut can only finish stories the browser compared in full", async () => {
  const square = (x: number) => page({ x, y: 8, level: 24 });
  const a = await changed("a", square(4));
  const b = await changed("b", square(12));
  const extra = square(28);
  extra.pixels.fill(60, (SIZE * 50 + 50) * 3, (SIZE * 50 + 51) * 3);
  const c = await changed("c", extra);
  const missing = await changed("missing", square(41));
  // The cached previews report one identical change, even on the story with an extra hunk.
  const rows = [a, b, c, missing].map(({ row }) => row);
  for (const row of rows) records.hold(pairOfRow(row), a.record);
  platform.hosted = true;
  const compute = vi.spyOn(differ, "computedRecord").mockImplementation(async (current) => {
    const found = [a, b, c].find(({ row }) => row.imageHash === current);
    if (!found) throw new Error("Missing image");
    return found.record;
  });
  try {
    const hook = hookOf(rows, "hosted-verification");
    await vi.waitFor(() => expect(offered(hook.now())).toEqual([["a", "b", "c"]]));
    expect(hook.now().missed).toBe(1);
    expect(hook.now().finishes(hook.now().offers[0]!).map(({ story }) => story)).toEqual(["a", "b"]);
    expect(compute).toHaveBeenCalledTimes(4);
  } finally {
    platform.hosted = false;
    compute.mockRestore();
  }
});
