import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The GitHub Pages build passes --base /uptown/ (see .github/workflows/pages.yml).
export default defineConfig({
  plugins: [react()],
  worker: { format: "es" },
  // three.js and drei make one ~1.2 MB chunk (~320 kB gzipped); fine for
  // now, split it when the town has more than one view.
  build: { chunkSizeWarningLimit: 1_500 },
});
