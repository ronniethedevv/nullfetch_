import { createConfig, http } from "wagmi";
import { bscTestnet } from "wagmi/chains";
import { injected } from "wagmi/connectors";

/**
 * The chain this app runs on. BSC testnet, and only BSC testnet: a wallet on anything else gets
 * a notice and a switch button rather than a screen full of empty values.
 */
export const CHAIN = bscTestnet;

/**
 * The RPC endpoint.
 *
 * `VITE_RPC_URL` at build time, falling back to the public endpoint. Buyers who turn on private
 * routing get a second client whose transport goes through the mixnet (P3.6); this one is the
 * ordinary path and the wallet uses its own connection whatever is set here.
 */
export const RPC_URL = import.meta.env.VITE_RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com";

export const wagmiConfig = createConfig({
  chains: [CHAIN],
  connectors: [injected()],
  transports: { [CHAIN.id]: http(RPC_URL) },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
