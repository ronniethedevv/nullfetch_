// @nullfetch/demo-rpc: a gated BSC testnet JSON-RPC proxy, which is the seller in the demo.
//
// Two endpoints are ungated and free: `/healthz`, and `/nf/whoami`, which echoes the caller's own
// source address back so a Routing Report can record the seller's view. Nothing here is keyed on
// an address and no address is logged, because many agents share a few Nym exit addresses.

export { loadConfig } from "./config.ts";
export { ALLOWED_METHODS, checkRpcBody, rpcErrorBody } from "./jsonrpc.ts";
export type { RpcCheck } from "./jsonrpc.ts";
export { HEALTH_PATH, RPC_PATH, WHOAMI_PATH, createDemoRequestHandler } from "./server.ts";
export type { DemoServerOptions } from "./server.ts";
export { startSeller } from "./main.ts";
