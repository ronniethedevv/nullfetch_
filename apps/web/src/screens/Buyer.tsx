import { useAccount } from "wagmi";
import { useApis, useBuyerSessions, useConfidentialBalanceHandle, useGrace } from "../hooks/useVaultReads.ts";
import { useAgentRequest } from "../hooks/useAgentRequest.ts";
import { useLinkedApi } from "../hooks/useLinkedApi.ts";
import { useProviders } from "../hooks/useProviders.ts";
import { useReveal } from "../hooks/useReveal.ts";
import { useVaultRefresh } from "../hooks/useVaultRefresh.ts";
import { BalanceCard } from "./buyer/BalanceCard.tsx";
import { TopUpCard } from "./buyer/TopUpCard.tsx";
import { ApproveCard } from "./buyer/ApproveCard.tsx";
import { AppsCard } from "./buyer/AppsCard.tsx";
import { WithdrawCard } from "./buyer/WithdrawCard.tsx";
import { RoutingCard } from "./buyer/RoutingCard.tsx";
import { ConnectCard } from "../components/ConnectCard.tsx";
import { ReadNotice } from "../components/ReadNotice.tsx";
import { readDeployment } from "../lib/deployment.ts";
import { CHAIN } from "../config/wagmi.ts";
import type { Hex } from "viem";

/**
 * The buyer dashboard.
 *
 * One permit covers every encrypted number on the screen, so the balance handle and each session's
 * four handles are gathered here and revealed together: a buyer who presses Show on the balance
 * should not be asked to sign again for a row underneath it.
 */
export function BuyerScreen(): React.ReactElement {
  const { address, isConnected } = useAccount();
  const state = readDeployment(CHAIN.id);
  const deployment = state.status === "ready" ? state.deployment : undefined;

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

  // The red notice above the tabs already explains an undeployed chain, so this adds nothing.
  if (state.status !== "ready" || deployment === undefined) return <></>;

  if (!isConnected || address === undefined) {
    return (
      <ConnectCard note="Connecting reads nothing private. Your numbers stay hidden until you ask for them.">
        {agent === undefined
          ? "Connect a wallet on BSC Testnet to see your balance, approve an app, or withdraw."
          : "An agent is asking for a budget. Connect the wallet that would pay for it, on BSC Testnet, to look at the request."}
      </ConnectCard>
    );
  }

  return (
    <>
      <ReadNotice failed={readFailed} />
      <BalanceCard handle={balanceHandle} reveal={reveal} />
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
      {/* `key` on the account: ApproveCard shows a one-time session private key until it is
          dismissed, and without this React kept the same instance across a wallet account switch,
          leaving one account's key on screen for whoever was now connected. */}
      <div className="w5 rail">
        <ApproveCard
          key={address}
          deployment={deployment}
          account={address}
          providers={providers}
          linked={linked}
          agent={agent}
          onAnswered={answered}
          // Known without a permit for an account that has never deposited, and after Show for the rest.
          nothingToSpend={reveal.read(balanceHandle) === 0n}
          onOpened={refresh}
          readFailed={readFailed}
        />
      </div>
      <TopUpCard key={address} deployment={deployment} account={address} onDeposited={refresh} />
      <WithdrawCard deployment={deployment} onWithdrawn={refresh} />
      <RoutingCard />
    </>
  );
}
