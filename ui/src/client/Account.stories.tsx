// The Worker's pages of someone's own account, as `/account` answers them.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { accountDeletedPage, accountPage } from "../worker/account-page.ts";
import { WholePage, wholePage } from "./stories/WholePage.tsx";

const meta = {
  title: "Pages/Account",
  ...wholePage,
  args: { title: "Account" },
} satisfies Meta<typeof WholePage>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Account: Story = { args: { srcDoc: String(accountPage()) } };
export const AccountOnAPhone: Story = { ...Account, globals: { viewport: { value: "390-844", isRotated: false } } };
export const Deleted: Story = { args: { srcDoc: String(accountDeletedPage()) } };
