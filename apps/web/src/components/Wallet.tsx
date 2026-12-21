import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { CHAIN } from "../config/wagmi.ts";
import { shortAddress } from "../lib/format.ts";

/**
 * Connect, the connected address, and the wrong-network notice.
 *
 * The wrong network is the most common way this app looks broken: every encrypted read comes back
 * empty and nothing says why. So it is stated in plain words, with the button that fixes it.
 */
export function WalletButton() {
  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors, isPending } = useConnect();
  const { disconnect } = useDisconnect();

  if (!isConnected) {
    const injectedConnector = connectors[0];
    return (
      <button
        className="primary"
        disabled={injectedConnector === undefined || isPending}
        onClick={() => injectedConnector !== undefined && connect({ connector: injectedConnector })}
      >
        {injectedConnector === undefined ? "No wallet found" : isPending ? "Connecting" : "Connect wallet"}
      </button>
    );
  }

  return (
    <div className="row">
      {chainId !== CHAIN.id ? <span className="pill warn">Wrong network</span> : null}
      <span className="addr dim">{shortAddress(address)}</span>
      <button className="quiet" onClick={() => disconnect()}>
        Disconnect
      </button>
    </div>
  );
}

/** The banner, shown above any screen that reads the chain. */
export function NetworkNotice() {
  const { isConnected, chainId } = useAccount();
  const { switchChain, isPending } = useSwitchChain();

  if (!isConnected || chainId === CHAIN.id) return null;

  return (
    <div className="notice warn">
      <p>Your wallet is on the wrong network. Switch to {CHAIN.name} to use this app.</p>
      <button onClick={() => switchChain({ chainId: CHAIN.id })} disabled={isPending}>
        {isPending ? "Switching" : `Switch to ${CHAIN.name}`}
      </button>
    </div>
  );
}
