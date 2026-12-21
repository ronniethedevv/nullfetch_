import { createRoutingStore } from "../lib/routing.ts";
import { RPC_URL } from "./rpc.ts";

/**
 * The page's one routing store.
 *
 * A module-level singleton rather than React state, because the wagmi transport is built once at
 * module load and the only thing that can change per request is the fetch it was handed. One
 * tunnel serves the whole page however the tree mounts and unmounts.
 */
export const routingStore = createRoutingStore({ rpcUrl: RPC_URL });
