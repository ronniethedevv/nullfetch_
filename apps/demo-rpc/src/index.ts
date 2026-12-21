// @nullfetch/demo-rpc: a gated BSC testnet JSON-RPC proxy, which is the seller in the demo.
//
// Two endpoints are ungated and free: `/healthz`, and `/nf/whoami`, which echoes the caller's own
// source address back so a Routing Report can record the seller's view. Nothing here is keyed on
// an address and no address is logged, because many agents share a few Nym exit addresses.

export { loadConfig } from "./config.js";
export type { DemoConfig, Env } from "./config.js";
export { readClientAddress, truncateAddress } from "./client-address.js";
export type { ClientAddressOptions } from "./client-address.js";
export { ALLOWED_METHODS, checkRpcBody, rpcErrorBody } from "./jsonrpc.js";
export type { RpcCheck } from "./jsonrpc.js";
export { HEALTH_PATH, RPC_PATH, WHOAMI_PATH, createDemoRequestHandler } from "./server.js";
export type { DemoServerOptions } from "./server.js";
export { startSeller } from "./main.js";
export type { RunningSeller } from "./main.js";
