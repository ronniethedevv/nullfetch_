import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { SITE_REPORT_PATH } from "@nullfetch/client";
import { defineConfig } from "vite";
import type { Plugin, PreviewServer, ViteDevServer } from "vite";
import { GET as providers } from "./api/providers.ts";
import { AGENT_PATHS, agentCsp } from "./src/agent/csp.ts";
import { DEFAULT_RPC_URL, dashboardCsp } from "./src/config/csp.ts";
import { isMixTunnelModule, makeRestartable } from "./src/config/mixnet-build.ts";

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
function cspHeaders(dev: boolean): Plugin {
  const policy = agentCsp({ dev });
  const dashboard = dashboardCsp({ rpcUrl: process.env.VITE_RPC_URL ?? DEFAULT_RPC_URL, dev });
  const serve = (server: ViteDevServer | PreviewServer): void => {
    server.middlewares.use((request, response, next) => {
      const path = (request.url ?? "").split("?")[0] ?? "";
      // The console's policy is the more specific one and wins on its own paths. Everything else is
      // the dashboard, which holds the wallet and the SDK's stored credentials and so needs a
      // policy of its own. Serving it here is what makes it something that gets exercised, rather
      // than something only true in production.
      response.setHeader("content-security-policy", AGENT_PATHS.includes(path) ? policy : dashboard);
      next();
    });
  };
  return {
    name: "nullfetch-csp",
    configureServer: (server) => {
      serve(server);
    },
    configurePreviewServer: (server) => {
      serve(server);
    },
  };
}

/** Answers `/api/providers` in development and in preview, where there is no host to run it. */
function providersApi(): Plugin {
  const serve = (server: ViteDevServer | PreviewServer): void => {
    server.middlewares.use(SITE_REPORT_PATH, (_, response) => {
      void providers().then(async (answer) => {
        response.writeHead(answer.status, Object.fromEntries(answer.headers));
        response.end(await answer.text());
      });
    });
  };
  return { name: "nullfetch-providers-api", configureServer: serve, configurePreviewServer: serve };
}

/** See `src/config/mixnet-build.ts` for what this changes and why. */
function restartableMixnet(): Plugin {
  return {
    name: "nullfetch-restartable-mixnet",
    transform: (code, id) => (isMixTunnelModule(id) ? { code: makeRestartable(code), map: null } : undefined),
  };
}

export default defineConfig(({ command, isPreview }) => ({
  // `command` is "serve" for `vite preview` as well as for the dev server, so preview would get
  // the dev relaxations and the one command meant to rehearse production would rehearse something
  // else. `isPreview` is the only thing that tells them apart.
  plugins: [react(), restartableMixnet(), cspHeaders(command === "serve" && isPreview !== true), providersApi()],
  // Bundled ahead of time in development they would skip the plugin above. Both are plain modules already.
  optimizeDeps: { exclude: ["@nymproject/mix-fetch", "@nymproject/mix-tunnel"] },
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
