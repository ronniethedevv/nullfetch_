/**
 * Nym's client, in a thread of its own. `node-driver.ts` starts it and is the only thing that talks to it.
 *
 * It has the thread to itself for three reasons. Its tunnel can be set up once and never again, so the only way to a new
 * one is a new copy. It opens direct connections to build the tunnel, and apart from it nothing may. And it writes to
 * the console, which in an MCP server is where the protocol goes.
 */
import { parentPort } from "node:worker_threads";
import { createBypassDetector } from "./detect.ts";
import type { SetupOptions } from "./tunnel.ts";

export type Order =
  | { do: "setup"; options: SetupOptions | undefined }
  | { do: "fetch"; url: string; init: RequestInit }
  | { do: "lookUp"; hostname: string }
  | { do: "connections" };

export interface Answered {
  status: number;
  statusText: string;
  headers: [string, string][];
  /** Absent for a status that has none, which is not the same as empty. */
  body?: ArrayBuffer;
}

for (const print of ["log", "info", "debug", "warn", "error"] as const) console[print] = () => {};
const detector = createBypassDetector();

// After the two lines above, so that nothing it does is missed.
const [{ mixFetch, setupMixTunnel }, { getMixTunnel }] = await Promise.all([
  import("@nymproject/mix-fetch"),
  import("@nymproject/mix-tunnel"),
]);

async function carryOut(order: Order): Promise<unknown> {
  switch (order.do) {
    case "setup":
      return setupMixTunnel(order.options);
    case "lookUp":
      return (await getMixTunnel()).mixDNS(order.hostname);
    case "connections":
      return detector.connections();
    case "fetch": {
      const response = await mixFetch(order.url, order.init);
      const { status, statusText, headers } = response;
      const answered: Answered = { status, statusText, headers: [...headers] };
      if (response.body !== null) answered.body = await response.arrayBuffer();
      return answered;
    }
  }
}

parentPort?.on("message", async ({ id, order }: { id: number; order: Order }) => {
  try {
    parentPort?.postMessage({ id, value: await carryOut(order) });
  } catch (error) {
    parentPort?.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
