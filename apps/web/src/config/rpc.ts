import { bscTestnet } from "wagmi/chains";
import { DEFAULT_RPC_URL } from "./csp.ts";

/**
 * The chain this app runs on. BSC testnet, and only BSC testnet: a wallet on anything else gets
 * a notice and a switch button rather than a screen full of empty values.
 */
export const CHAIN = bscTestnet;

/**
 * The RPC endpoint.
 *
 * `VITE_RPC_URL` at build time, falling back to the public endpoint. It lives in its own module
 * because the routing store needs it and the wagmi config needs the routing store: one file
 * holding all three would be a cycle.
 */
export const RPC_URL = import.meta.env.VITE_RPC_URL ?? DEFAULT_RPC_URL;
