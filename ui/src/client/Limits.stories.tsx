// The Worker's page of what a project has used of its limits, as `/:owner/:repo/limits` answers it.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { LIMITS } from "../worker/limits.ts";
import { limitsPage, type LimitsView } from "../worker/limits-page.ts";
import { WholePage, wholePage } from "./stories/WholePage.tsx";

const meta = {
  title: "Pages/Limits",
  ...wholePage,
  args: { title: "Limits" },
} satisfies Meta<typeof WholePage>;
export default meta;

type Story = StoryObj<typeof meta>;

const story = (view: Partial<LimitsView>): Story => ({
  args: {
    srcDoc: String(limitsPage({ owner: "octocat", name: "hello-world", used: { renders: 48_210, files: 3_902, bytes: 1_730_000_000 }, limits: LIMITS, pausedByOperator: false, now: Date.UTC(2026, 11, 29), ...view })),
  },
});

export const WellWithin: Story = story({});
export const OutOfRenders: Story = story({ used: { renders: 2_004_118, files: 61_377, bytes: 21_400_000_000 } });
export const OutOfRendersOnAPhone: Story = { ...OutOfRenders, globals: { viewport: { value: "390-844", isRotated: false } } };
export const PausedByTheOperator: Story = story({ pausedByOperator: true });
