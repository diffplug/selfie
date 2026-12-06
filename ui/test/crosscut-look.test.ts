// `useCrosscuts` itself, under React with no page, with a server that refuses one pair's record, and
// pixels handed over as the store has them, where a browser would decode them.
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

const images = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../src/client/pixels.ts", async (original) => ({ ...(await original<object>()), pixelsOf: async (_url: string, hash: string) => images.get(hash) }));

const SIZE = 60;
/** A gray page, with a 6×6 square of one level on it. */
function page(square: { readonly x: number; readonly y: number; readonly level: number } | null): RawImage {
  const pixels = new Uint8Array(SIZE * SIZE * 3).fill(200);
  if (square !== null) for (let y = square.y; y < square.y + 6; y++) pixels.fill(square.level, (y * SIZE + square.x) * 3, (y * SIZE + square.x + 6) * 3);
  return { width: SIZE, height: SIZE, pixels };
}

const golden = page(null);

/** A changed story, and the record of its pair. */
async function changed(story: string, current: RawImage) {
  const [imageHash, goldenHash] = await Promise.all([imageHashOf(current), imageHashOf(golden)]);
  images.set(imageHash, current).set(goldenHash, golden);
  const row = { story, state: "changed", imageHash, goldenHash, failure: null, decision: null, goldenStorybookUrl: null, goldenViewport: null } as Comparable;
  return { row, record: await recordOf(current, golden) };
}

/** React with no page: a hook draws nothing, so all its root needs is a document to listen on. */
function hookOf(rows: readonly RenderRow[]) {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("HTMLIFrameElement", class {});
  const root = createRoot({ nodeType: 9, addEventListener: () => undefined } as unknown as Document);
  let state!: CrosscutState;
  const Probe = ({ rows }: { readonly rows: readonly RenderRow[] }) => {
    state = useCrosscuts("batch", rows, true, true);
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
