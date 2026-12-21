import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import type { Plugin, PreviewServer, ViteDevServer } from "vite";
import { AGENT_PATHS, agentCsp } from "./src/agent/csp.ts";

/**
 * The app is a static site with two pages: the dashboards, and the agent console, which needs its
 * own Content Security Policy from the host's response header.
 *
 * `deployments.json` is imported from the repository root, which is outside this workspace, so
 * the dev server is told it may serve from the root.
 */

/**
 * Serves the console's policy in development and in preview.
 *
 * The policy is the one in `src/agent/csp.ts`, which is also what `vercel.json` carries, so the
 * policy that gets exercised locally is the policy that ships. Without this the console works in
 * development and breaks in production, which is the worst way to find out that `worker-src` was
 * missing.
 */
function agentCspHeader(dev: boolean): Plugin {
  const policy = agentCsp({ dev });
  const serve = (server: ViteDevServer | PreviewServer): void => {
    server.middlewares.use((request, response, next) => {
      const path = (request.url ?? "").split("?")[0] ?? "";
      if (AGENT_PATHS.includes(path)) response.setHeader("content-security-policy", policy);
      next();
    });
  };
  return {
    name: "nullfetch-agent-csp",
    configureServer: (server) => {
      serve(server);
    },
    configurePreviewServer: (server) => {
      serve(server);
    },
  };
}

export default defineConfig(({ command, isPreview }) => ({
  // `command` is "serve" for `vite preview` as well as for the dev server, so preview would get
  // the dev relaxations and the one command meant to rehearse production would rehearse something
  // else. `isPreview` is the only thing that tells them apart.
  plugins: [react(), agentCspHeader(command === "serve" && isPreview !== true)],
  server: {
    fs: { allow: ["../.."] },
  },
  build: {
    target: "es2023",
    sourcemap: true,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("index.html", import.meta.url)),
        agent: fileURLToPath(new URL("agent.html", import.meta.url)),
      },
    },
  },
}));
