import { startGate } from "@nullfetch/gate";
import type { RunningGate } from "@nullfetch/gate";
import { loadConfig } from "./config.ts";
import { createDemoRequestHandler } from "./server.ts";

/** Starts the demo seller: a gate that checks the JSON-RPC method before it takes payment. */
export async function startSeller(env: NodeJS.ProcessEnv = process.env): Promise<RunningGate> {
  return startGate(loadConfig(env), createDemoRequestHandler);
}
