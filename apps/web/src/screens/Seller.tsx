import { useAccount } from "wagmi";
import {
  sameAddress,
  useAllSessions,
  useApis,
  useConfidentialRevenueHandle,
  useGrace,
  useMaxTextBytes,
} from "../hooks/useVaultReads.ts";
import { useProviders } from "../hooks/useProviders.ts";
import { useReveal } from "../hooks/useReveal.ts";
import { useVaultRefresh } from "../hooks/useVaultRefresh.ts";
import { ConnectCard } from "../components/ConnectCard.tsx";
import { ReadNotice } from "../components/ReadNotice.tsx";
import { ApisCard } from "./seller/ApisCard.tsx";
import { RevenueCard } from "./seller/RevenueCard.tsx";
import { RefundCard } from "./seller/RefundCard.tsx";
import { RegisterCard } from "./seller/RegisterCard.tsx";
import { GateCard } from "./seller/GateCard.tsx";
import { readDeployment } from "../lib/deployment.ts";
import { CHAIN, RPC_URL } from "../config/wagmi.ts";
import type { Hex } from "viem";

/**
 * Used only until the read lands. 256 is what `MAX_TEXT_BYTES()` returns on the deployed vault,
 * read from chain 97 rather than guessed; the live value still wins once it arrives.
 */
const FALLBACK_MAX_TEXT_BYTES = 256;

/**
 * The seller dashboard.
 *
 * Revenue is the only encrypted number here, and it is under the same one-tap permit as the
 * buyer's figures: nothing asks the wallet for anything until the seller presses Show.
 */
export function SellerScreen(): React.ReactElement {
  const { address, isConnected } = useAccount();
  const state = readDeployment(CHAIN.id);
  const deployment = state.status === "ready" ? state.deployment : undefined;

  const grace = useGrace(deployment?.vault);
  const maxTextBytes = useMaxTextBytes(deployment?.vault);
  const revenueHandle = useConfidentialRevenueHandle(deployment?.vault, address);
  const { apis, isLoading: apisLoading, error: apisError } = useApis(deployment?.vault);
  const { sessions, error: sessionsError } = useAllSessions(deployment?.vault);
  const providers = useProviders(deployment, apis);
  const refresh = useVaultRefresh();
  const readFailed = apisError !== null || sessionsError !== null;

  const handles: Hex[] = revenueHandle === undefined ? [] : [revenueHandle];
  const reveal = useReveal(deployment?.vault, handles);

  // The red notice above already explains an undeployed chain.
  if (state.status !== "ready" || deployment === undefined) return <></>;

  if (!isConnected || address === undefined) {
    return (
      <ConnectCard note="Your revenue stays hidden until you ask for it, and only you can read it.">
        Connect a wallet on BSC Testnet to register an API, see your revenue, or withdraw it.
      </ConnectCard>
    );
  }

  const mine = providers.filter((api) => sameAddress(api.owner, address));

  return (
    <>
      <ReadNotice failed={readFailed} />
      <RevenueCard deployment={deployment} handle={revenueHandle} reveal={reveal} onWithdrawn={refresh} />
      <ApisCard
        deployment={deployment}
        apis={mine}
        sessions={sessions}
        grace={grace}
        onChanged={refresh}
        reading={apisLoading}
        readFailed={readFailed}
      />
      {/* `key` on the account: the settler field is seeded from the connected address once, so
          without this a switch left the previous account proposed as settler. */}
      <div className="w5 rail">
        <RegisterCard
          key={address}
          deployment={deployment}
          account={address}
          maxTextBytes={maxTextBytes === undefined ? FALLBACK_MAX_TEXT_BYTES : Number(maxTextBytes)}
          onRegistered={refresh}
        />
        {mine.length === 0 ? null : (
          <RefundCard
            key={`refund ${address}`}
            deployment={deployment}
            account={address}
            mine={mine}
            sessions={sessions}
            hasRevenue={revenueHandle !== undefined && BigInt(revenueHandle) !== 0n}
            onRefunded={refresh}
          />
        )}
      </div>
      <GateCard apis={mine} rpcUrl={RPC_URL} />
    </>
  );
}
