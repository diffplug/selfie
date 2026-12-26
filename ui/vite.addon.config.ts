// Builds the Storybook addon's page into `dist-addon/`, one script and one stylesheet, which the addon's server gives
// to Storybook's own page: docs/specs/storybook-addon.md.
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "selfie-shadow-root",
      // After Vite has written the stylesheet.
      enforce: "post",
      // It's drawn in a shadow root, where `:root` is nothing and the host is what holds everything.
      generateBundle(_, bundle) {
        for (const file of Object.values(bundle)) {
          if (file.type === "asset" && file.fileName.endsWith(".css")) file.source = String(file.source).replaceAll(":root", ":host");
        }
      },
    },
  ],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist-addon",
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
    lib: { entry: "src/client/addon/main.tsx", formats: ["iife"], name: "SelfieAddon", fileName: () => "addon.js", cssFileName: "addon" },
  },
});
