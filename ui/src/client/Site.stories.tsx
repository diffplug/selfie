// selfie.dev, from `site/public/`, which `.storybook/main.ts` serves at Storybook's root.
import type { Meta, StoryObj } from "@storybook/react-vite";
import { WholePage, wholePage } from "./stories/WholePage.tsx";

const meta = { title: "Site", ...wholePage } satisfies Meta<typeof WholePage>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Home: Story = { args: { title: "selfie.dev", src: "home.html" } };
export const HomeOnAPhone: Story = { ...Home, globals: { viewport: { value: "390-844", isRotated: false } } };
export const Welcome: Story = { args: { title: "You're on the list", src: "welcome.html" } };
export const NotFound: Story = { args: { title: "Page not found", src: "404.html" } };
