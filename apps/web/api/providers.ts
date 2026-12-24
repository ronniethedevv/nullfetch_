import { DEFAULT_RPC_URL } from "../src/config/csp.ts";
import { readDeployment } from "../src/lib/deployment.ts";
import { createProvidersHandler, readEndpoints } from "../src/server/providers.ts";

const state = readDeployment(97);

/** Served at `/api/providers` by the host, and by `vite.config.ts` in development and preview. */
export const GET: () => Promise<Response> =
  state.status === "ready"
    ? createProvidersHandler({
        endpoints: readEndpoints(state.deployment.vault, process.env.VITE_RPC_URL ?? DEFAULT_RPC_URL),
      })
    : () => Promise.resolve(Response.json({ error: "not_deployed" }, { status: 404 }));
