import { useEffect, useRef, useState } from "react";
import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { useEncrypt } from "@zama-fhe/react-sdk";
import { decodeEventLog, isAddress } from "viem";
import type { Address, Hex } from "viem";
import { TxState } from "../../components/Tx.tsx";
import { CopyButton } from "../../components/Value.tsx";
import { AgentRequest } from "./AgentRequest.tsx";
import { formatAmount, parseAmount, shortAddress } from "../../lib/format.ts";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import { CHAIN } from "../../config/rpc.ts";
import { VAULT_ABI, expiryFromDays, inOfferOrder, isLinkableEndpoint, isLocalEndpoint } from "../../lib/vault.ts";
import { HELPER_COMMANDS, clientSnippet, generateSessionKey, sessionString } from "../../lib/session-key.ts";
import { writeLabel } from "../../lib/labels.ts";
import type { ApiWithId } from "../../hooks/useVaultReads.ts";
import type { Deployment } from "../../lib/deployment.ts";

const EXPIRY_CHOICES = [1, 7, 30] as const;

/**
 * Approving one app: pick an API, cap it, set an expiry, choose how it gets its key.
 *
 * Two things here are security, not decoration. Registration is permissionless, so every listing
 * is marked unverified and the endpoint is only ever a link when it is https; a `javascript:` URL
 * registered by anyone would otherwise run in this page. And a generated key is shown exactly
 * once, after the transaction, because nothing in this app stores it.
 *
 * A third is what a link from an agent may fill in, which is the agent's address and nothing else.
 * The cap starts empty then, so that no amount is approved that the buyer did not type.
 */
export function ApproveCard({
  deployment,
  account,
  apis,
  agent,
  onAnswered,
  nothingToSpend,
  onOpened,
  readFailed,
}: {
  deployment: Deployment;
  account: Address;
  apis: ApiWithId[];
  /** From the link this page was opened with, if an agent sent one. */
  agent: Address | "damaged" | undefined;
  /** The buyer approved that agent or turned it away. */
  onAnswered: () => void;
  /** The balance is known to be zero. */
  nothingToSpend: boolean;
  onOpened: () => void;
  /** The read failed, so an empty picker means nothing. */
  readFailed: boolean;
}): React.ReactElement {
  const [apiId, setApiId] = useState<string>("");
  const [label, setLabel] = useState("");
  const [capTyped, setCapTyped] = useState<string | undefined>(undefined);
  const [days, setDays] = useState<number>(7);
  const [mode, setMode] = useState<"generate" | "address">("generate");
  const [pastedAddress, setPastedAddress] = useState("");
  const [generated, setGenerated] = useState<{ privateKey: Hex; address: Address } | null>(null);
  const [shown, setShown] = useState<{ session: string; endpoint: string; toAgent: boolean } | null>(null);
  // The agent whose code the buyer has checked, not a yes or no: a second link brings a second agent.
  const [checked, setChecked] = useState<Address | undefined>(undefined);

  const encrypt = useEncrypt();
  const open = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: open.data });

  const chosen = apis.find((api) => api.apiId.toString(10) === apiId);
  const asking = agent === "damaged" ? undefined : agent;
  const capInput = capTyped ?? (asking === undefined ? "1" : "");
  const cap = parseAmount(capInput, TOKEN_DECIMALS);
  const generates = asking === undefined && mode === "generate";
  /** The key the app already holds. A generated one is made when Approve is pressed. */
  const appAddress = asking ?? (isAddress(pastedAddress) ? pastedAddress : undefined);

  // `open.data === undefined` is what stops a second press. `open.isPending` covers the wallet
  // prompt only: it clears the moment the transaction is sent, and the receipt then takes a block or
  // two. A press in that window would generate a second key and send a second `openSession`, which
  // leaves the first session funded behind a key this card has already dropped from state, with no
  // way to recover it short of revoking and waiting out the refund.
  //
  // A paused listing is refused on chain, so the button does not offer it.
  const ready =
    chosen !== undefined &&
    chosen.active &&
    cap !== undefined &&
    cap > 0n &&
    !nothingToSpend &&
    (generates || appAddress !== undefined) &&
    (asking === undefined || checked === asking) &&
    !encrypt.isPending &&
    !open.isPending &&
    open.data === undefined;

  // The session id comes from the receipt's own event, never from a count read afterwards: another
  // buyer opening a session between the two reads would hand this buyer the wrong id, and the id
  // is half of the session string.
  //
  // In an effect rather than in the render body, because it sets state: doing that during render
  // re-enters the component before the first pass finishes and React warns about it. The ref makes
  // it run once per receipt even though the effect's inputs change again when the state lands.
  const handled = useRef<Hex | undefined>(undefined);
  useEffect(() => {
    if (receipt.data === undefined || chosen === undefined) return;
    if (handled.current === receipt.data.transactionHash) return;

    const openedId = sessionIdFromReceipt(receipt.data.logs, deployment.vault);
    if (openedId === undefined) return;
    handled.current = receipt.data.transactionHash;

    if (label.trim().length > 0) writeLabel(openedId, label);
    setShown({
      session: generated === null ? "" : sessionString(openedId, generated.privateKey),
      endpoint: chosen.endpoint,
      // By the key that was sent, not by the link alone: one can arrive while a made key is being mined,
      // and that key is only ever shown here.
      toAgent: generated === null && asking !== undefined,
    });
    // Dropped from state as soon as it has been shown once. Nothing in this app stores it.
    setGenerated(null);
    onOpened();
  }, [receipt.data, chosen, deployment.vault, generated, label, asking, onOpened]);

  // Opened from a link, the card is what the buyer came for, and on a phone it is well down the page.
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (agent !== undefined) card.current?.scrollIntoView({ block: "start" });
  }, [agent]);
  // The form gives way to something shorter, which leaves the page further down than the buyer was. What
  // is off the screen then is the key that is shown once.
  useEffect(() => {
    if (shown !== null) card.current?.scrollIntoView({ block: "nearest" });
  }, [shown]);

  function startAgain(): void {
    setShown(null);
    setLabel("");
    setCapTyped(undefined);
    setPastedAddress("");
    // Or the finished transaction would go on blocking the button.
    open.reset();
    encrypt.reset();
    if (asking !== undefined) onAnswered();
  }

  if (shown?.toAgent === true) {
    return (
      <section className="card" ref={card}>
        <h2>Your agent is approved</h2>
        <p>Go back to it and tell it so. It finds the session by itself, and there is nothing to copy.</p>
        <button type="button" onClick={startAgain}>
          Done
        </button>
      </section>
    );
  }

  if (shown !== null) {
    return (
      <section className="card" ref={card}>
        <h2>Your app is approved</h2>
        {shown.session.length > 0 ? (
          <>
            <p className="notice warn">
              This key is shown once. Anyone with it can spend up to this app&apos;s limit until it expires or you
              revoke it.
            </p>
            <pre className="secret">{shown.session}</pre>
            <CopyButton text={shown.session} label="Copy the session string" />
          </>
        ) : (
          <p>
            The session is open for the address you gave. That app signs with the key it already holds, so there is
            nothing here to copy.
          </p>
        )}
        {shown.session.length > 0 && (
          <>
            <h3>With a program you already have</h3>
            <p>
              The helper runs on your machine and signs what other programs send. Use its address,{" "}
              <code>http://127.0.0.1:8402</code>, in place of the seller&apos;s. It works with curl, Python and most
              SDKs.
            </p>
            <pre className="snippet">{HELPER_COMMANDS}</pre>
            <CopyButton text={HELPER_COMMANDS} label="Copy the commands" />
          </>
        )}
        <h3>From your own code</h3>
        <pre className="snippet">
          {clientSnippet({ endpoint: shown.endpoint, chainId: deployment.chainId, vault: deployment.vault })}
        </pre>
        <button type="button" onClick={startAgain}>
          Done
        </button>
      </section>
    );
  }

  return (
    <section className="card follow" ref={card}>
      <h2>Approve an app</h2>

      {agent === "damaged" && (
        <p className="notice err">
          The address in that link is not complete. Ask your agent for the link again, and copy all of it.
        </p>
      )}
      {asking !== undefined && (
        <AgentRequest
          agent={asking}
          matches={checked === asking}
          onMatches={(matches) => setChecked(matches ? asking : undefined)}
          onDismiss={onAnswered}
        />
      )}
      {nothingToSpend && (
        <p className="notice warn">
          Your balance is empty, so an app approved now could spend nothing. Deposit some cUSDC first, under Top up.
        </p>
      )}

      <label>
        API
        <select value={apiId} onChange={(event) => setApiId(event.target.value)}>
          <option value="">Choose one</option>
          {inOfferOrder(apis).map((api) => (
            // The id is in the label because a name is whatever the registrant typed: two
            // listings can carry the same name and the same owner, and a buyer picking between
            // them needs something that is actually unique.
            <option key={api.apiId.toString(10)} value={api.apiId.toString(10)}>
              #{api.apiId.toString(10)} {api.name} ({shortAddress(api.owner)}){api.active ? "" : " (paused)"}
              {isLocalEndpoint(api.endpoint) ? " (local address)" : ""}
            </option>
          ))}
        </select>
      </label>

      {apis.length === 0 ? (
        <p className="dim small">
          {readFailed
            ? "The list of APIs could not be read just now, so the picker is empty for want of an answer rather than for want of listings."
            : "No APIs are registered on this deployment yet."}
        </p>
      ) : null}

      {chosen !== undefined && (
        <div className="api-detail">
          <p className="dim small">
            Owner {shortAddress(chosen.owner)}.{" "}
            {isLinkableEndpoint(chosen.endpoint) ? (
              <a href={chosen.endpoint} target="_blank" rel="noreferrer noopener">
                {chosen.endpoint}
              </a>
            ) : (
              <span>{chosen.endpoint}</span>
            )}
          </p>
          <p className="dim small">
            {formatAmount(chosen.pricePerCall, TOKEN_DECIMALS)} cUSDC a call. The seller can charge a multiple of that
            for some routes, and lists them at <code>/nf/info</code> on that address.
          </p>
          <p className="notice warn small">
            Not verified by NullFetch. Anyone can register a listing under any name. Check the owner address against the
            provider you mean to pay.
          </p>
          {isLocalEndpoint(chosen.endpoint) && (
            <p className="notice warn small">
              That address means the seller&apos;s own machine, so an app anywhere else cannot call it.
            </p>
          )}
          {chosen.active ? null : (
            <p className="notice err small">
              This listing is paused by its owner. The vault refuses a new app on it, so there is nothing to approve.
              Sessions that are already open keep working.
            </p>
          )}
        </div>
      )}

      <label>
        Label, for you only
        <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="research agent" />
      </label>

      <label>
        Cap in cUSDC
        <input
          inputMode="decimal"
          value={capInput}
          onChange={(event) => setCapTyped(event.target.value)}
          aria-invalid={capInput.length > 0 && cap === undefined}
        />
      </label>

      <fieldset>
        <legend>Expires in</legend>
        <div className="seg">
          {EXPIRY_CHOICES.map((choice) => (
            <label key={choice}>
              <input type="radio" name="expiry" checked={days === choice} onChange={() => setDays(choice)} />
              {choice} {choice === 1 ? "day" : "days"}
            </label>
          ))}
        </div>
      </fieldset>

      {asking === undefined && (
        <fieldset>
          <legend>Key</legend>
          <div className="seg">
            <label>
              <input type="radio" name="key" checked={mode === "generate"} onChange={() => setMode("generate")} />
              Generate a key for this app
            </label>
            <label>
              <input type="radio" name="key" checked={mode === "address"} onChange={() => setMode("address")} />
              Use my app&apos;s address
            </label>
          </div>
          {mode === "address" && (
            <input
              aria-label="Your app's address"
              value={pastedAddress}
              onChange={(event) => setPastedAddress(event.target.value)}
              placeholder="0x…"
              aria-invalid={pastedAddress.length > 0 && !isAddress(pastedAddress)}
            />
          )}
        </fieldset>
      )}

      <button
        type="button"
        className="primary wide"
        disabled={!ready}
        onClick={() => {
          if (chosen === undefined || cap === undefined) return;
          const key = generates ? generateSessionKey() : null;
          setGenerated(key);
          const keyAddress = key?.address ?? appAddress;
          if (keyAddress === undefined) return;

          // Encrypted for the vault, because the vault is what imports it with `fromExternal`.
          encrypt.mutate(
            {
              values: [{ value: cap, type: "euint64" }],
              contractAddress: deployment.vault,
              userAddress: account,
            },
            {
              onSuccess: (result) => {
                const encrypted = result.encryptedValues[0];
                if (encrypted === undefined) return;
                open.writeContract({
                  address: deployment.vault,
                  abi: VAULT_ABI,
                  functionName: "openSession",
                  args: [
                    chosen.apiId,
                    keyAddress,
                    encrypted as Hex,
                    result.inputProof,
                    expiryFromDays(days, BigInt(Math.floor(Date.now() / 1000))),
                  ],
                  chainId: CHAIN.id,
                });
              },
            },
          );
        }}
      >
        {encrypt.isPending
          ? "Encrypting the cap"
          : open.isPending
            ? "Check your wallet"
            : open.data !== undefined
              ? "Opening the session"
              : "Approve"}
      </button>

      <p className="dim small">
        The cap is encrypted before it is sent, which can take half a minute. The set-aside is the smaller of the cap
        and your balance.
      </p>

      <TxState
        explorer={deployment.explorer}
        hash={open.data}
        pending={open.isPending || receipt.isLoading}
        error={encrypt.error ?? open.error ?? receipt.error}
        mined={receipt.data?.status}
        done="Session opened"
      />
    </section>
  );
}

/** Pulls the new session id out of the vault's own `SessionOpened` log. */
export function sessionIdFromReceipt(
  logs: readonly { address: string; topics: readonly string[]; data: string }[],
  vault: Address,
): bigint | undefined {
  for (const log of logs) {
    if (log.address.toLowerCase() !== vault.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({
        abi: VAULT_ABI,
        topics: log.topics as [signature: Hex, ...args: Hex[]],
        data: log.data as Hex,
      });
      if (decoded.eventName === "SessionOpened") {
        const args = decoded.args as unknown as { sessionId: bigint };
        return args.sessionId;
      }
    } catch {
      // Another contract's log, or one this ABI does not cover. Not an error.
    }
  }
  return undefined;
}
