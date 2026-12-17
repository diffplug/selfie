import { fn } from "storybook/test";
import { UnrecordedBanners } from "../ActionFailure.tsx";
import type { Unrecorded } from "../unrecorded.ts";

/** Says these didn't go through, as the page around every screen does. */
export const ShownUnrecorded = ({ failures }: { readonly failures: readonly Unrecorded[] }) => <UnrecordedBanners failures={failures} onDismiss={fn()} />;
