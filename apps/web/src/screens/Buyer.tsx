import { Fragment } from "react";
import { useAccount } from "wagmi";
import { useApis, useBuyerSessions, useConfidentialBalanceHandle, useGrace } from "../hooks/useVaultReads.ts";
import { useAgentRequest } from "../hooks/useAgentRequest.ts";
import { useLinkedApi } from "../hooks/useLinkedApi.ts";
import { useProviders } from "../hooks/useProviders.ts";
import { useReveal } from "../hooks/useReveal.ts";
import { useVaultRefresh } from "../hooks/useVaultRefresh.ts";
import { BalanceCard } from "./buyer/BalanceCard.tsx";
import { TopUpCard } from "./buyer/TopUpCard.tsx";
import { ApprovalNotice } from "./buyer/ApprovalNotice.tsx";
import { ApproveCard } from "./buyer/ApproveCard.tsx";
import { AppsCard } from "./buyer/AppsCard.tsx";
import { WithdrawCard } from "./buyer/WithdrawCard.tsx";
import { RoutingCard } from "./buyer/RoutingCard.tsx";
import { ConnectCard } from "../components/ConnectCard.tsx";
import { useDeployment } from "../components/Deployment.tsx";
import { Page } from "../components/Page.tsx";
import { ReadNotice } from "../components/ReadNotice.tsx";
import { TestBnbNotice } from "../components/TestBnb.tsx";
import type { Route } from "../lib/route.ts";
import type { Hex } from "viem";

/**
 * The buyer's pages.
 *
 * One permit covers every encrypted number on them, so the balance handle and each session's
 * four handles are gathered here and revealed together: a buyer who presses Show on the balance
 * should not be asked to sign again for a row underneath it.
 */
export function BuyerScreen({ route }: { route: Route }): React.ReactElement {
  const { address, isConnected } = useAccount();
  const deployment = useDeployment();

  const grace = useGrace(deployment?.vault);
  const balanceHandle = useConfidentialBalanceHandle(deployment?.vault, address);
  const { apis, error: apisError } = useApis(deployment?.vault);
  const { sessions, isLoading: sessionsLoading, error: sessionsError } = useBuyerSessions(deployment?.vault, address);
  const refresh = useVaultRefresh();
  const { agent, answered } = useAgentRequest();
  const providers = useProviders(deployment, apis);
  const linked = useLinkedApi();
  // One flag for the screen: which of the two reads failed changes nothing a buyer can act on.
  const readFailed = apisError !== null || sessionsError !== null;

  const handles: Hex[] = [];
  if (balanceHandle !== undefined) handles.push(balanceHandle);
  for (const session of sessions) handles.push(session.setAside, session.spent);
  // After the rest, because the first ones are asked for first, and only where there is another day to spend in.
  for (const session of sessions) {
    if (!session.closed && session.revokedAt === 0n) handles.push(session.dailyLimit, session.dayCeiling);
  }
  const reveal = useReveal(deployment?.vault, handles);

  // The red notice under the title already explains an undeployed chain, so this adds nothing.
  if (deployment === undefined) return <></>;

  return (
    <>
      {isConnected && address !== undefined ? (
        // `key` on the account, so that nothing one account typed or was told stays on the screen for the next.
        <Fragment key={address}>
          <ReadNotice failed={readFailed} />
          {route === "buyer/routing" ? null : <TestBnbNotice account={address} />}
          <Page shown={route === "buyer" || route === "buyer/money"}>
            <ApprovalNotice account={address} />
            <BalanceCard handle={balanceHandle} reveal={reveal} onMoneyPage={route === "buyer/money"} />
          </Page>
          <Page shown={route === "buyer"}>
            <AppsCard
              deployment={deployment}
              sessions={sessions}
              apis={apis}
              grace={grace}
              reveal={reveal}
              onChanged={refresh}
              reading={sessionsLoading}
              readFailed={readFailed}
            />
          </Page>
          <Page shown={route === "buyer/approve"}>
            <ApproveCard
              // A new link from an agent starts the form again, so that it finds nothing filled in by another.
              key={agent}
              deployment={deployment}
              account={address}
              providers={providers}
              linked={linked}
              agent={agent}
              onDone={answered}
              // Known without a permit for an account that has never deposited, and after Show for the rest.
              free={reveal.read(balanceHandle)}
              onOpened={refresh}
              readFailed={readFailed}
            />
          </Page>
          <Page shown={route === "buyer/money"}>
            <TopUpCard deployment={deployment} account={address} onChanged={refresh} />
            <WithdrawCard deployment={deployment} empty={reveal.read(balanceHandle) === 0n} onWithdrawn={refresh} />
          </Page>
        </Fragment>
      ) : route === "buyer/routing" ? null : (
        <ConnectCard note="Connecting reads nothing private. Your numbers stay hidden until you ask for them.">
          {agent === undefined
            ? "Connect a wallet on BSC Testnet to see your balance, approve an app, or withdraw."
            : "An agent is asking for a budget. Connect the wallet that would pay for it, on BSC Testnet, to look at the request."}
        </ConnectCard>
      )}
      <Page shown={route === "buyer/routing"}>
        <RoutingCard />
      </Page>
    </>
  );
}
