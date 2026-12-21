import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ZamaProvider } from "@zama-fhe/react-sdk";
import type { ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { wagmiConfig } from "./config/wagmi.ts";
import { zamaConfig } from "./config/zama.ts";

/**
 * Wallet, query cache and FHE SDK, in the order the SDK needs them.
 *
 * Nothing here asks for a signature. The SDK prompts only when a screen calls `useGrantPermit`,
 * which is always behind a button the buyer pressed: a page that opens a wallet prompt on load
 * trains people to approve without reading, and here what they would be approving is the right to
 * decrypt their own balance.
 */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A routed read can take seconds and a refetch costs a relayer round trip, so nothing
      // refetches just because the window regained focus.
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

export function Providers({ children }: { children: ReactNode }) {
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <ZamaProvider config={zamaConfig}>{children}</ZamaProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
