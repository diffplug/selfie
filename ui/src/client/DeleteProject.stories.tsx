// The Worker's pages for deleting a project, as `/:owner/:repo/delete` answers them.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { deletedPage, deletePage, notAdminPage } from "../worker/delete-page.ts";
import { WholePage, wholePage } from "./stories/WholePage.tsx";

const meta = {
  title: "Pages/Delete a project",
  ...wholePage,
  args: { title: "Delete a project" },
} satisfies Meta<typeof WholePage>;
export default meta;

type Story = StoryObj<typeof meta>;

const PROJECT = { owner: "octocat", name: "hello-world" };

export const Asking: Story = { args: { srcDoc: String(deletePage({ ...PROJECT, mistyped: false })) } };
export const AskingOnAPhone: Story = { ...Asking, globals: { viewport: { value: "390-844", isRotated: false } } };
export const Mistyped: Story = { args: { srcDoc: String(deletePage({ ...PROJECT, mistyped: true })) } };
export const NotAnAdmin: Story = { args: { srcDoc: String(notAdminPage(PROJECT)) } };
export const Deleted: Story = { args: { srcDoc: String(deletedPage(PROJECT)) } };
