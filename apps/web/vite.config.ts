import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The app is a static site: one page here, and the agent console as its own page later, because
 * that page needs its own Content Security Policy from the host's response header.
 *
 * `deployments.json` is imported from the repository root, which is outside this workspace, so
 * the dev server is told it may serve from the root.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    fs: { allow: ["../.."] },
  },
  build: {
    target: "es2023",
    sourcemap: true,
  },
});
