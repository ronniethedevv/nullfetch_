import { useMutationState } from "@tanstack/react-query";
import { useAccount, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { DEFAULT_RPC_URL } from "../config/csp.ts";
import { CHAIN } from "../config/wagmi.ts";
import { shortAddress } from "../lib/format.ts";

/**
 * Connecting, disconnecting and the wrong-network notice.
 *
 * The wrong network is the most common way this app looks broken: every encrypted read comes back
 * empty and nothing says why. So it is stated in plain words, with the button that fixes it.
 */

/** Solid where connecting is the only thing to do on the page, quieter in the header. */
export function ConnectButton({ primary = false }: { primary?: boolean }): React.ReactElement {
  const { connect, connectors, isPending } = useConnect();
  const injectedConnector = connectors[0];
  return (
    <button
      type="button"
      className={primary ? "primary" : undefined}
      disabled={injectedConnector === undefined || isPending}
      onClick={() => injectedConnector !== undefined && connect({ connector: injectedConnector })}
    >
      {injectedConnector === undefined ? "No wallet found" : isPending ? "Connecting" : "Connect wallet"}
    </button>
  );
}

/** In the header on a wide screen and in the menu on a phone, where the bar has no room for it. */
export function DisconnectButton(): React.ReactElement | null {
  const { isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  if (!isConnected) return null;
  return (
    <button type="button" className="quiet" onClick={() => disconnect()}>
      Disconnect
    </button>
  );
}

/** The end of the header: the connect button, or who is connected and whether the network is right. */
export function WalletStatus(): React.ReactElement {
  const { address, isConnected, chainId } = useAccount();
  if (!isConnected) return <ConnectButton />;

  const rightNetwork = chainId === CHAIN.id;
  return (
    <span className="wallet">
      <i className={rightNetwork ? "sig" : "sig warn"} aria-hidden="true" />
      <span className="sr">{rightNetwork ? `Connected on ${CHAIN.name}` : "Connected on the wrong network"}</span>
      {rightNetwork ? null : (
        <span className="pill warn" aria-hidden="true">
          Wrong network
        </span>
      )}
      <span className="addr" title={address}>
        {shortAddress(address)}
      </span>
      <DisconnectButton />
    </span>
  );
}

/**
 * What a wallet that has never seen this network is given to reach it by.
 *
 * The public endpoint, on the ordinary port. The one in viem's record of the chain is on 8545, which some networks
 * block, and MetaMask then waits on it with nothing on the screen. `RPC_URL` is not used, because it may carry a key,
 * and a stranger's wallet would keep it.
 */
export const NEW_NETWORK = { rpcUrls: [DEFAULT_RPC_URL] };

/** The banner, shown above any screen that reads the chain. */
export function NetworkNotice() {
  const { isConnected, chainId } = useAccount();
  const { switchChain, isPending, error } = useSwitchChain();

  if (!isConnected || chainId === CHAIN.id) return null;

  return (
    <div className="notice warn">
      <p>Your wallet is on the wrong network. Switch to {CHAIN.name} to use this app.</p>
      <button
        onClick={() => switchChain({ chainId: CHAIN.id, addEthereumChainParameter: NEW_NETWORK })}
        disabled={isPending}
      >
        {isPending ? "Waiting for your wallet" : "Switch network"}
      </button>
      {error === null ? null : <NetworkByHand />}
    </div>
  );
}

/** A wallet can refuse a network, or fail to add it, and says so only to itself. The names are MetaMask's own. */
export function NetworkByHand(): React.ReactElement {
  const { name, id, nativeCurrency, blockExplorers } = CHAIN;
  const fields = [
    ["Network name", name],
    ["RPC URL", DEFAULT_RPC_URL],
    ["Chain ID", id],
    ["Currency symbol", nativeCurrency.symbol],
    ["Block explorer", blockExplorers.default.url],
  ] as const;
  return (
    <>
      <p role="alert">Your wallet did not switch. Try again, or add the network in your wallet by hand:</p>
      <dl className="facts">
        {fields.map(([field, value]) => (
          <div key={field}>
            <dt>{field}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** Why the last press of Connect came to nothing. There are two such buttons, so it is said once, in one place. */
export function ConnectNotice(): React.ReactElement | null {
  const { isConnected } = useAccount();
  const last = useMutationState({ filters: { mutationKey: ["connect"] }, select: ({ state }) => state.error }).at(-1);
  if (isConnected || last === undefined || last === null) return null;
  return (
    <p className="notice err" role="alert">
      {connectProblem(last)}
    </p>
  );
}

export function connectProblem(error: Error): string {
  if (error.name === "ProviderNotFoundError") {
    return "There is no wallet in this browser. Add one, such as MetaMask, and reload the page. On a phone, open this page inside your wallet app instead.";
  }
  if (/already pending/i.test(error.message)) {
    return "Your wallet is already asking about this. Open it and answer there.";
  }
  if (/rejected|denied/i.test(error.message)) return "You turned the connection down in your wallet.";
  return "Your wallet did not connect. Open it, unlock it and try again.";
}
