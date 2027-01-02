import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import type { RenderRow } from "../shared/api.ts";
import { hunkKeysOfRow } from "./crosscuts.ts";
import { computedRecord } from "./differ.ts";
import { useFetched } from "./hooks.ts";
import { rows } from "./stories/fixtures.ts";
import { RECORDS } from "./stories/images.generated.ts";
import { drawOn, moveRendered, press, pressSettled, settled, StoryPage, writeIn, type StoryPageArgs } from "./stories/storyPage.tsx";

/** A story with these of its hunks accepted, whose keys are what its images really hold. */
function Accepted({ row, hunks, add }: { readonly row: RenderRow; readonly hunks: readonly number[]; readonly add?: StoryPageArgs["add"] }) {
  const { data: keys } = useFetched(row.story, () => hunkKeysOfRow(row));
  if (keys === null) return null;
  const accepted = new Set(hunks.flatMap((hunk) => keys[hunk] ?? []));
  return <StoryPage row={row} accepted={accepted} {...(add === undefined ? {} : { add })} />;
}

const meta = { title: "Pages/Story/Crosscuts", component: Accepted } satisfies Meta<typeof Accepted>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A redrawn golden is only there once it's been drawn and loaded. */
const drawn = async (canvasElement: HTMLElement) => {
  await within(canvasElement).findByText(/^Accepted crosscuts account for/);
  await within(canvasElement).findByText("Golden with crosscuts");
  await settled(canvasElement);
};

const SEVERAL = rows.several("pages-home--rearranged");
const TALLER = rows.taller("components-list--with-new-row");

/** What this browser's differ makes of a pair from a canvas, never a record held, which must be what Node makes of it from `sharp`. */
const computed = async (row: RenderRow) => computedRecord(row.imageHash!, row.goldenHash!);

/** Two pairs' records, which are their keys pinned from Node in `cli/test/hunk-keys.test.ts`, and the very record Node made. */
const keysPinned = async () => {
  await expect(await computed(SEVERAL)).toEqual(RECORDS["several-golden"]);
  await expect((await computed(SEVERAL)).keys).toEqual([
    "160x36>160x36:1843e6604d1dcfaf0900b0bcac5ee9b378c27100cb52d3811d660b9df64704dd:c89ffb053af02df055c75152c634d8a478a67386de1e88f222dbbeee33341685",
    "160x36>160x36:c89ffb053af02df055c75152c634d8a478a67386de1e88f222dbbeee33341685:1843e6604d1dcfaf0900b0bcac5ee9b378c27100cb52d3811d660b9df64704dd",
    "1136x16>1136x16:b3dcc6b680943a55d3619d309b8048c31d1166b0dba9e5af3e8bc97c9dcac9b1:14a2de9c3c416f1f404432c01de59429d394f5400cfe0e036bd5bf732844b63f",
  ]);
  await expect((await computed(rows.mixed("pages-home--mixed"))).keys).toEqual([
    "1200x704>1200x734:90ca5f0979f1e2a78cfeb28b792845983d05653b03236b0ba951b3b01f31dfdb:b9b45d2d4708ee6493951cf314b5544e5376b8b1aa3bdcc9ba3e7dc2a40a414f",
  ]);
};

export const PartlyAccepted: Story = {
  args: { row: SEVERAL, hunks: [0] },
  play: async ({ canvasElement }) => {
    await keysPinned();
    await drawn(canvasElement);
  },
};
export const AllAccepted: Story = {
  args: { row: SEVERAL, hunks: RECORDS["several-golden"].diff.hunks.map((_, index) => index) },
  play: async ({ canvasElement }) => drawn(canvasElement),
};
export const GrewAndAccepted: Story = { args: { row: TALLER, hunks: [0] }, play: async ({ canvasElement }) => drawn(canvasElement) };
export const FlippingWhatsLeft: Story = {
  args: { row: SEVERAL, hunks: [0] },
  play: async ({ canvasElement }) => {
    await drawn(canvasElement);
    await pressSettled("f")({ canvasElement });
  },
};
export const GoldenOnRecord: Story = {
  args: { row: SEVERAL, hunks: [0] },
  play: async ({ canvasElement }) => {
    await drawn(canvasElement);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Show the golden on record" }));
    await expect(within(canvasElement).getByRole("button", { name: "Show with crosscuts" })).toBeVisible();
  },
};
/** Going back to the golden on record opens a gap above a box that's drawn, which stays on the pixels it was drawn around. */
export const ABoxDrawnHoldsAsTheGoldenChanges: Story = {
  args: { row: rows.shorter("components-list--with-row-gone"), hunks: [0], add: fn(async () => undefined) },
  play: async ({ args, canvasElement }) => {
    await drawn(canvasElement);
    await press("r")();
    const rejecting = await within(canvasElement).findByRole("dialog", { name: /^Rejecting/ });
    const drawAndSave = async (before: () => Promise<void>) => {
      await settled(canvasElement);
      const crop = canvasElement.querySelector<HTMLElement>('.selfie-crop[data-side="current"]')!;
      const { height } = crop.getBoundingClientRect();
      await drawOn(crop, [20, height * 0.8], [120, height * 0.9]);
      await moveRendered();
      await before();
      writeIn(rejecting, "This");
      await userEvent.click(within(rejecting).getByRole("button", { name: /^Save note/ }));
      await moveRendered();
      return (args.add as ReturnType<typeof fn>).mock.lastCall![0].box;
    };
    const held = await drawAndSave(async () => undefined);
    const changed = await drawAndSave(async () => {
      await userEvent.click(within(canvasElement).getByRole("button", { name: "Show the golden on record" }));
      await settled(canvasElement);
    });
    await expect(held).not.toBeNull();
    await expect(changed).toEqual(held);
  },
};
