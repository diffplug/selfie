// Selfie in a running Storybook's own page, which its addon adds this script to: docs/specs/storybook-addon.md.
import { registerPortalRoot } from "@primer/react";
import { createRoot } from "react-dom/client";
import { ADDON_SERVER } from "../base.ts";
import { startKeeping } from "../kept.ts";
import { drawIn } from "../pageRoot.ts";
import { Shell } from "../Shell.tsx";
import { Addon } from "./Addon.tsx";
import "./addon.css";

/** What `navigate` says in `ui/src/client/router.tsx`, which Storybook's own router hears only as the browser going back would be. */
const NAVIGATED = "selfie:navigate";

function draw(): void {
  const host = document.createElement("div");
  host.id = "selfie-addon";
  // Primer's themes are for an element with these, and in here nothing's under the document's.
  Object.assign(host.dataset, { colorMode: "auto", lightTheme: "light", darkTheme: "dark" });
  const shadow = host.attachShadow({ mode: "open" });
  const styles = document.createElement("link");
  styles.rel = "stylesheet";
  styles.href = `${ADDON_SERVER}/addon.css`;
  const page = document.createElement("div");
  page.className = "selfie-addon";
  Object.assign(page.dataset, { ...host.dataset });
  shadow.append(styles, page);
  // Typing a note is no shortcut of Storybook's.
  for (const type of ["keydown", "keypress", "keyup"]) host.addEventListener(type, (event) => event.stopPropagation());
  window.addEventListener(NAVIGATED, () => window.dispatchEvent(new PopStateEvent("popstate")));
  drawIn(shadow, page);
  registerPortalRoot(page);
  styles.addEventListener("load", () => {
    void startKeeping().then(() =>
      createRoot(page).render(
        <Shell colorMode="auto">
          <Addon />
        </Shell>,
      ),
    );
  });
  document.body.append(host);
}

if (ADDON_SERVER !== null) {
  if (document.body === null) document.addEventListener("DOMContentLoaded", draw);
  else draw();
}
