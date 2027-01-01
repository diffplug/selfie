// The Worker's pages for adding a repository, as `/new` answers them.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { addingPage, invitationPage } from "../worker/sign-up-page.ts";
import { WholePage, wholePage } from "./stories/WholePage.tsx";

const meta = {
  title: "Pages/Add a repository",
  ...wholePage,
  args: { title: "Add a repository" },
} satisfies Meta<typeof WholePage>;
export default meta;

type Story = StoryObj<typeof meta>;

const FROM_GITHUB = [
  { owner: "octocat", name: "hello-world", isPrivate: false, isHosted: false },
  { owner: "octocat", name: "already-here", isPrivate: false, isHosted: true },
  { owner: "octocat", name: "renamed", isPrivate: false, isHosted: true, isRenamed: true },
  { owner: "octocat", name: "a-design-system-with-a-name-that-goes-on-for-longer-than-most", isPrivate: false, isHosted: false },
  { owner: "octocat", name: "secret-plans", isPrivate: true, isHosted: false },
];

export const First: Story = { args: { srcDoc: String(addingPage({ repositories: [], problem: null, given: "" })) } };
export const BackFromGitHub: Story = { args: { srcDoc: String(addingPage({ repositories: FROM_GITHUB, problem: null, given: "" })) } };
export const BackFromGitHubOnAPhone: Story = { ...BackFromGitHub, globals: { viewport: { value: "390-844", isRotated: false } } };
export const NotTheirs: Story = { args: { srcDoc: String(addingPage({ repositories: [], problem: "not-yours", given: "octocat/hello-world" })) } };
export const NotInvited: Story = { args: { srcDoc: String(invitationPage(false)) } };
export const Asked: Story = { args: { srcDoc: String(invitationPage(true)) } };
