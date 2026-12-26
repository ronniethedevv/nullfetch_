import { createConfig, createConnector, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { ROUTED_TIMEOUT_MS } from "../../../../packages/nym/src/tunnel.ts";
import { askAgain } from "../lib/ask-again.ts";
import { routingStore } from "./routing.ts";
import { CHAIN, RPC_URL } from "./rpc.ts";

export { CHAIN, RPC_URL } from "./rpc.ts";

/** The wallet in the page. Everything it is asked, by this app or by the Zama SDK, goes through `getProvider`. */
const walletInPage = createConnector((config) => {
  const connector = injected()(config);
  return {
    ...connector,
    async getProvider() {
      const wallet = await connector.getProvider();
      return wallet === undefined ? undefined : askAgain(wallet);
    },
  };
});

/**
 * One transport, two routes.
 *
 * The fetch is the routing store's, which is direct while the private routing switch is off and
 * goes through the mixnet while it is on. Swapping transports would mean rebuilding the wagmi
 * config and remounting the provider, which drops the wallet connection and every cached read;
 * swapping the fetch underneath one transport changes the route of the next request and nothing
 * else. The wallet's own transactions never come through here: they go to the injected provider.
 *
 * `timeout` is the routed one for both routes, because a transport cannot have two. It costs a
 * direct read nothing in practice: an unreachable endpoint fails on the connection rather than on
 * this deadline. `retryCount` is 0 because viem's retry would re-send a routed call that may
 * already be in the tunnel; the query cache still retries once, which is the retry a person sees.
 */
export const wagmiConfig = createConfig({
  chains: [CHAIN],
  connectors: [walletInPage],
  // The app offers the one wallet above. Left on, this finds the same wallet a second time under its own name, and
  // after a reload the page would hold two connections to it.
  multiInjectedProviderDiscovery: false,
  transports: {
    [CHAIN.id]: http(RPC_URL, {
      fetchFn: routingStore.fetch,
      timeout: ROUTED_TIMEOUT_MS,
      retryCount: 0,
      batch: false,
    }),
  },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
