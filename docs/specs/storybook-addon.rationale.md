# Storybook addon: why

## In Storybook

**Why an addon.** The people who'd write these notes are already looking at a running Storybook, and one line in its config is less to do than a render, which needs Docker and a build.

**Why none of Storybook's API.** An addon that draws in Storybook's panels imports its manager's API, which moved between packages in 8, 9, and 10, so most such addons release a major version for each of Storybook's. The config fields this uses, the frame's ID, and the URL are the same in all three.

## Notes in Storybook

**Why Alt+Shift+R, and not `r` as in `selfie ui`.** Someone in a Storybook is using the component, which may take plain keys, and a stray one would hold the story still and may bring up the browser's question. The button alone isn't enough, since going to it ends a hover, and clicking it takes the focus, which closes many menus. Alt+Shift+R is `selfie ui`'s letter, and no shortcut of Storybook 8, 9, or 10, where Alt+R alone starts the story over, nor in what Chrome, Edge, and macOS list. Alt+Shift+N is Chrome's split view on Windows and Linux, and Storybook 10 has Alt+Shift+E, I, and L. Firefox's list wasn't read.

**Why in the browser.** `selfie ui` keeps its pages' notes on its server since it's on a new port each run. A Storybook is usually on the same one, so its origin's storage lasts. Two projects, or two worktrees, can take turns on that port, so the key names both.

## Where it answers

**Why Storybook's own port.** A Storybook often runs somewhere other than the browser: over SSH, in a dev container, or on another machine, with its one port forwarded. An addon on a second, random port is missing there with nothing to say why.
