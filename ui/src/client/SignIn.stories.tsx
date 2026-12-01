// The Worker's sign-in page, as `GET /sign-in` answers it.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { signInPage } from "../worker/sign-in-page.ts";
import { WholePage, wholePage } from "./stories/WholePage.tsx";

const meta = {
  title: "Pages/Sign in",
  ...wholePage,
  args: { title: "Sign in to Selfie" },
} satisfies Meta<typeof WholePage>;
export default meta;

type Story = StoryObj<typeof meta>;

export const SignIn: Story = { args: { srcDoc: String(signInPage("/", false, null)) } };
export const Failed: Story = { args: { srcDoc: String(signInPage("/", true, "4F7KQ2ZD")) } };
export const FailedWithNoCode: Story = { args: { srcDoc: String(signInPage("/", true, null)) } };
