import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Primer alone is past Vite's warning size.
    chunkSizeWarningLimit: 2000,
  },
});
