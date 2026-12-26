# Storybook addon: why

## In Storybook

**Why an addon.** The people who'd write these notes are already looking at a running Storybook, and one line in its config is less to do than a render, which needs Docker and a build.

**Why none of Storybook's API.** An addon that draws in Storybook's panels imports its manager's API, which moved between packages in 8, 9, and 10, so most such addons release a major version for each of Storybook's. The config fields this uses, the frame's ID, and the URL are the same in all three.

## Notes in Storybook

**Why in the browser.** `selfie ui` keeps its pages' notes on its server since it's on a new port each run. A Storybook is usually on the same one, so its origin's storage lasts. Two projects, or two worktrees, can take turns on that port, so the key names both.
