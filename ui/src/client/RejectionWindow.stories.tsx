import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, Stack, Text } from "@primer/react";
import { useState } from "react";
import { expect, fireEvent, fn, userEvent, within } from "storybook/test";
import { plural } from "../shared/plural.ts";
import type { Note } from "../shared/api.ts";
import { Keys } from "./Keys.tsx";
import { useHotkeys } from "./hooks.ts";
import { RejectionWindow } from "./RejectionWindow.tsx";
import { note } from "./stories/fixtures.ts";
import { BUTTON, StoryPage, moveRendered, writeIn } from "./stories/storyPage.tsx";

interface Args {
  /** The first story's notes when Reject was pressed. */
  readonly notes?: readonly Note[];
  /** Starts on the last change, with nowhere to go next. */
  readonly last?: boolean;
  /** The real page is behind it, with its own `r`. */
  readonly onAPage?: boolean;
  readonly onNext: () => void;
  readonly onCancel: () => void;
}

const CHANGES = [BUTTON.story, "components-badge--new", "pages-settings--account"];

/**
 * The window as the page drives it, so it can be tried: each note saved is kept, Cancel closes it, and going to the next
 * change goes to the next of three made-up stories, where Reject or `r` opens it again.
 */
function Window({ notes: before = [], last = false, onAPage = false, onNext, onCancel }: Args) {
  const [at, setAt] = useState(last ? CHANGES.length - 1 : 0);
  const [open, setOpen] = useState(true);
  const [notes, setNotes] = useState<Readonly<Record<string, readonly Note[]>>>({ [CHANGES[at]!]: before });
  const story = CHANGES[at]!;
  const storyNotes = notes[story] ?? [];
  const movesOn = at < CHANGES.length - 1;
  useHotkeys(open || onAPage ? {} : { r: () => setOpen(true) });
  const onSave = async (text: string) => {
    setNotes((all) => ({ ...all, [story]: [...(all[story] ?? []), note(100 + Object.values(all).flat().length, { story, text })] }));
    return true;
  };
  return (
    <>
      {!onAPage && (
        <Stack gap="condensed" style={{ padding: "14rem 24px 24px" }}>
          <Text as="p">
            Change {at + 1} of {CHANGES.length}: <strong>{story}</strong>, {storyNotes.length === 0 ? "not rejected" : `rejected, with ${plural(storyNotes.length, "note")}`}.
          </Text>
          <Stack direction="horizontal" gap="condensed">
            <Button variant="danger" disabled={open} onClick={() => setOpen(true)} trailingVisual={() => <Keys keys="r" />}>
              Reject
            </Button>
            <Button onClick={() => (setAt(0), setNotes({}), setOpen(true))}>Start over</Button>
          </Stack>
        </Stack>
      )}
      {open && (
        <RejectionWindow
          story={story}
          notes={storyNotes}
          movesOn={movesOn}
          onSave={onSave}
          onNext={() => {
            onNext();
            setOpen(false);
            if (movesOn) setAt(at + 1);
          }}
          onCancel={() => {
            onCancel();
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

const meta = { title: "Parts/Rejection window", component: Window, args: { onNext: fn(), onCancel: fn() } } satisfies Meta<typeof Window>;
export default meta;
type Story = StoryObj<typeof meta>;

const inWindow = (canvasElement: HTMLElement) => within(within(canvasElement).getByRole("dialog", { name: /^Rejecting/ }));

const write = (canvasElement: HTMLElement, text: string) => writeIn(within(canvasElement).getByRole("dialog", { name: /^Rejecting/ }), text);

const ONE = [note(11, { box: { x: 32, y: 450, width: 160, height: 36 }, text: "Too quiet. Should this be the page's main action?" })];

export const JustOpened: Story = {
  play: async ({ canvasElement }) => {
    await expect(inWindow(canvasElement).getByRole("button", { name: /^Cancel/ })).toBeEnabled();
    await expect(inWindow(canvasElement).getByRole("button", { name: /^Save note/ })).toBeDisabled();
  },
};
export const WritingTheFirstNote: Story = {
  play: async ({ canvasElement }) => {
    write(canvasElement, "This label is too quiet next to the heading");
    await expect(inWindow(canvasElement).getByRole("button", { name: /^Cancel/ })).toBeDisabled();
  },
};
export const OneNoteSaved: Story = {
  play: async ({ canvasElement }) => {
    write(canvasElement, "This label is too quiet next to the heading");
    await userEvent.click(inWindow(canvasElement).getByRole("button", { name: /^Save note/ }));
    await expect(inWindow(canvasElement).getByRole("textbox")).toHaveValue("");
    await expect(inWindow(canvasElement).getByRole("button", { name: /^Go to next change/ })).toBeEnabled();
  },
};
export const WritingAnotherNote: Story = {
  args: { notes: ONE },
  play: async ({ canvasElement }) => {
    write(canvasElement, "Also the whole page feels cramped");
    await expect(inWindow(canvasElement).getByRole("button", { name: /^Go to next change/ })).toBeDisabled();
  },
};
export const ManyNotes: Story = {
  args: {
    notes: [
      ...ONE,
      note(12, { text: "Also the whole page feels cramped, so let's give it more room, which is a long enough thing to say that it stops." }),
      note(13, { box: { x: 0, y: 0, width: 400, height: 48 }, text: "The header lost its shadow." }),
    ],
  },
};
export const OnTheLastChange: Story = { args: { notes: ONE, last: true } };
export const EscapeCancels: Story = {
  play: async ({ canvasElement, args }) => {
    fireEvent.keyDown(inWindow(canvasElement).getByRole("textbox"), { key: "Escape" });
    await expect(args.onCancel).toHaveBeenCalled();
  },
};
export const EscapeNeverLosesANote: Story = {
  play: async ({ canvasElement, args }) => {
    write(canvasElement, "This label is too quiet");
    fireEvent.keyDown(inWindow(canvasElement).getByRole("textbox"), { key: "Escape" });
    await expect(args.onCancel).not.toHaveBeenCalled();
  },
};
export const ModShiftEnterGoesToTheNext: Story = {
  args: { notes: ONE },
  play: async ({ canvasElement, args }) => {
    fireEvent.keyDown(inWindow(canvasElement).getByRole("textbox"), { key: "Enter", metaKey: true, shiftKey: true });
    await expect(args.onNext).toHaveBeenCalled();
  },
};
export const Dragged: Story = {
  play: async ({ canvasElement }) => {
    const window = within(canvasElement).getByRole("dialog", { name: /^Rejecting/ });
    const title = window.querySelector<HTMLElement>(".selfie-rejection-window-title")!;
    const { left, top } = title.getBoundingClientRect();
    const [x, y] = [left + 40, top + 12];
    await userEvent.pointer([
      { keys: "[MouseLeft>]", target: title, coords: { clientX: x, clientY: y } },
      { target: title, coords: { clientX: x - 120, clientY: y + 100 } },
      { keys: "[/MouseLeft]", target: title, coords: { clientX: x - 120, clientY: y + 100 } },
    ]);
    await expect(window.getBoundingClientRect().top).toBeGreaterThan(top + 80);
  },
};

/** A second finger put down while it's dragged doesn't take it over, and lifting that finger doesn't drop it. */
export const DraggedByOnePointer: Story = {
  play: async ({ canvasElement }) => {
    const window = within(canvasElement).getByRole("dialog", { name: /^Rejecting/ });
    const title = window.querySelector<HTMLElement>(".selfie-rejection-window-title")!;
    const { left, top } = title.getBoundingClientRect();
    const [x, y] = [left + 40, top + 12];
    // 1 is the mouse, which the browser lets an element capture. 7 is a made-up finger it would refuse, so it only
    // comes second, where nothing captures it.
    const [first, second] = [{ pointerId: 1, button: 0 }, { pointerId: 7, button: 0 }];
    await fireEvent.pointerDown(title, { ...first, clientX: x, clientY: y });
    await fireEvent.pointerMove(title, { ...first, clientX: x - 120, clientY: y + 100 });
    await moveRendered();
    const { left: draggedLeft, top: draggedTop } = window.getBoundingClientRect();
    await fireEvent.pointerDown(title, { ...second, clientX: x + 200, clientY: y + 20 });
    await fireEvent.pointerMove(title, { ...second, clientX: x + 300, clientY: y + 300 });
    // So a takeover would show before it's checked for.
    await moveRendered();
    await fireEvent.pointerUp(title, second);
    await expect(window.getBoundingClientRect().left).toBe(draggedLeft);
    await expect(window.getBoundingClientRect().top).toBe(draggedTop);
    await fireEvent.pointerMove(title, { ...first, clientX: x - 120, clientY: y + 160 });
    await moveRendered();
    await fireEvent.pointerUp(title, first);
    await expect(window.getBoundingClientRect().top).toBe(draggedTop + 60);
  },
};

/** Where it opens on a story's page: along the top, over the title, and clear of the images. */
export const OverAStorysPage: Story = {
  render: (args) => (
    <>
      <StoryPage row={BUTTON} />
      <Window {...args} onAPage />
    </>
  ),
};
