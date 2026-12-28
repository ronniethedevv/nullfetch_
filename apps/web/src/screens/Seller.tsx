import { Fragment } from "react";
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
import { useDeployment } from "../components/Deployment.tsx";
import { Page } from "../components/Page.tsx";
import { ReadNotice } from "../components/ReadNotice.tsx";
import { TestBnbNotice } from "../components/TestBnb.tsx";
import { ApisCard } from "./seller/ApisCard.tsx";
import { DescribeCard } from "./seller/DescribeCard.tsx";
import { RevenueCard } from "./seller/RevenueCard.tsx";
import { RefundCard } from "./seller/RefundCard.tsx";
import { RegisterCard } from "./seller/RegisterCard.tsx";
import { GateCard } from "./seller/GateCard.tsx";
import { RPC_URL } from "../config/wagmi.ts";
import type { Route } from "../lib/route.ts";
import type { Hex } from "viem";

/**
 * Used only until the read lands. 256 is what `MAX_TEXT_BYTES()` returns on the deployed vault,
 * read from chain 97 rather than guessed; the live value still wins once it arrives.
 */
const FALLBACK_MAX_TEXT_BYTES = 256;

/**
 * The seller's pages.
 *
 * Revenue is the only encrypted number here, and it is under the same one-tap permit as the
 * buyer's figures: nothing asks the wallet for anything until the seller presses Show.
 */
export function SellerScreen({ route }: { route: Route }): React.ReactElement {
  const { address, isConnected } = useAccount();
  const deployment = useDeployment();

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
  if (deployment === undefined) return <></>;

  if (!isConnected || address === undefined) {
    return (
      <ConnectCard note="Your revenue stays hidden until you ask for it, and only you can read it.">
        Connect a wallet on BSC Testnet to register an API, see your revenue, or withdraw it.
      </ConnectCard>
    );
  }

  const mine = providers.filter((api) => sameAddress(api.owner, address));

  return (
    // `key` on the account, so that nothing one account typed or was told stays on the screen for the next.
    <Fragment key={address}>
      <ReadNotice failed={readFailed} />
      <TestBnbNotice account={address} />
      <Page shown={route === "seller"}>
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
      </Page>
      <Page shown={route === "seller/add"}>
        <RegisterCard
          deployment={deployment}
          account={address}
          maxTextBytes={maxTextBytes === undefined ? FALLBACK_MAX_TEXT_BYTES : Number(maxTextBytes)}
          onRegistered={refresh}
        />
      </Page>
      <Page shown={route === "seller/gate"}>
        <GateCard key={mine.at(-1)?.apiId.toString(10)} apis={mine} rpcUrl={RPC_URL} />
        <DescribeCard />
      </Page>
      <Page shown={route === "seller/refund"}>
        <RefundCard
          deployment={deployment}
          account={address}
          mine={mine}
          sessions={sessions}
          hasRevenue={revenueHandle !== undefined && BigInt(revenueHandle) !== 0n}
          onRefunded={refresh}
        />
      </Page>
    </Fragment>
  );
}
