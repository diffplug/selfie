import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { startKeeping } from "./kept.ts";
import { Shell } from "./Shell.tsx";

// After what's kept is read, so nothing kept flickers in.
void startKeeping().then(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Shell colorMode="auto">
        <App />
      </Shell>
    </StrictMode>,
  ),
);
