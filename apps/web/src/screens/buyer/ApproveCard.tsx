import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useConfig } from "wagmi";
import { useEncrypt } from "@zama-fhe/react-sdk";
import { cheapest } from "@nullfetch/client";
import { decodeEventLog, isAddress, zeroAddress } from "viem";
import type { Address, Hex } from "viem";
import { AmountField } from "../../components/AmountField.tsx";
import { TxState } from "../../components/Tx.tsx";
import { CopyButton } from "../../components/Value.tsx";
import { ProviderIdentity } from "../../components/ProviderIdentity.tsx";
import { AgentRequest } from "./AgentRequest.tsx";
import { amountProblem, formatAmount, parseAmount } from "../../lib/format.ts";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import type { Amount } from "../../lib/amounts.ts";
import { approvalStore } from "../../lib/approval.ts";
import { Refused, send } from "../../lib/send.ts";
import type { SendStep } from "../../lib/send.ts";
import { VAULT_ABI, expiryFromDays } from "../../lib/vault.ts";
import { canApprove, needsWord, optionLabel, priceText, splitProviders } from "../../lib/providers.ts";
import type { Provider } from "../../lib/providers.ts";
import { HELPER_COMMANDS, clientSnippet, generateSessionKey, sessionString } from "../../lib/session-key.ts";
import { writeLabel } from "../../lib/labels.ts";
import type { Deployment } from "../../lib/deployment.ts";

const EXPIRY_CHOICES = [1, 7, 30] as const;

const STEP_LABEL: Record<SendStep, string> = {
  preparing: "Encrypting the amounts",
  checking: "Checking it would work",
  wallet: "Check your wallet",
  mining: "Opening the app",
};

const WAITING = "You can look at the other pages meanwhile. Leave this tab open.";

/**
 * Approving one app: pick an API, cap it, set an expiry, choose how it gets its key.
 *
 * Some of this is security, not decoration. Registration is permissionless, so anyone can list a
 * copy of a real provider and settle the whole of what a buyer sets aside for it. The menu offers only
 * listings that the site they name has confirmed. One the site has disowned cannot be approved here at
 * all, and any other needs the buyer to say they know whose it is. The endpoint is only ever a link when
 * it is https; a `javascript:` URL registered by anyone would otherwise run in this page. And a
 * generated key is shown exactly once, after the transaction, because nothing in this app stores it.
 *
 * Last is what a link from an agent may fill in, which is the agent's address and nothing else.
 * The cap starts empty then, so that no amount is approved that the buyer did not type.
 */
export function ApproveCard({
  deployment,
  account,
  providers,
  linked,
  agent,
  onDone,
  free,
  onOpened,
  readFailed,
}: {
  deployment: Deployment;
  account: Address;
  providers: Provider[];
  /** The listing the address bar points at, chosen for the buyer but not vouched for. */
  linked: bigint | undefined;
  /** From the link this page was opened with, if an agent sent one. */
  agent: Address | "damaged" | undefined;
  /** The buyer is through with the form: an app is approved and its key put away, or an agent turned down. */
  onDone: () => void;
  /** The balance that is not set aside for any app, once it can be read. */
  free: Amount;
  onOpened: () => void;
  /** The read failed, so an empty picker means nothing. */
  readFailed: boolean;
}): React.ReactElement {
  const [apiId, setApiId] = useState<string>(linked?.toString(10) ?? "");
  const [showRest, setShowRest] = useState(false);
  /** The unconfirmed listing the buyer has said they know, not a yes or no: they can still change it. */
  const [known, setKnown] = useState<bigint | undefined>(undefined);
  const [label, setLabel] = useState("");
  const [capTyped, setCapTyped] = useState<string | undefined>(undefined);
  const [dailyInput, setDailyInput] = useState("");
  const [days, setDays] = useState<number>(7);
  const [mode, setMode] = useState<"generate" | "address">("generate");
  const [pastedAddress, setPastedAddress] = useState("");
  // The agent whose code the buyer has checked, not a yes or no: a second link brings a second agent.
  const [checked, setChecked] = useState<Address | undefined>(undefined);

  const encrypt = useEncrypt();
  const config = useConfig();
  const approval = useSyncExternalStore(approvalStore.subscribe, () => approvalStore.get(account));
  const shown = approval?.step === "open" ? approval : null;
  const underWay = approval !== undefined && approval.step !== "open" && approval.step !== "failed";

  const chosen = providers.find((api) => api.apiId.toString(10) === apiId);
  // Nobody can approve a paused one, so it is here only when a link brought the buyer to it.
  const { listed, undescribed, rest } = splitProviders(providers.filter((api) => api.active || api === chosen));
  const offered = showRest ? rest : rest.filter((api) => api === chosen);
  const asking = agent === "damaged" ? undefined : agent;
  const capInput = capTyped ?? (asking === undefined ? "1" : "");
  const cap = parseAmount(capInput, TOKEN_DECIMALS);
  /** Left empty, the cap: a limit that never binds. The chain is given two encrypted numbers either way. */
  const daily = dailyInput.trim() === "" ? cap : parseAmount(dailyInput, TOKEN_DECIMALS);
  const generates = asking === undefined && mode === "generate";
  /** The key the app already holds. A generated one is made when Approve is pressed. */
  const pasted = isAddress(pastedAddress) && pastedAddress !== zeroAddress ? pastedAddress : undefined;
  const appAddress = asking ?? pasted;

  // What would leave an app that can never make a call.
  const price = chosen === undefined ? undefined : cheapest(chosen.pricePerCall, chosen.said).price;
  const tooLittle = (amount: bigint | undefined): string | undefined =>
    price !== undefined && amount !== undefined && amount > 0n && amount < price
      ? `A call costs at least ${formatAmount(price, TOKEN_DECIMALS)} cUSDC, so this would not pay for any.`
      : undefined;
  const capProblem = amountProblem(capInput, TOKEN_DECIMALS) ?? tooLittle(cap);
  const limited = dailyInput.trim().length > 0;
  const dailyProblem = limited ? (amountProblem(dailyInput, TOKEN_DECIMALS) ?? tooLittle(daily)) : undefined;
  const balance = typeof free === "bigint" ? free : undefined;
  const nothingToSpend = balance !== undefined && (balance === 0n || balance < (price ?? 0n));

  // A paused listing is refused on chain, and a copied one takes the money and does nothing, so the
  // button offers neither.
  const ready =
    chosen !== undefined &&
    canApprove(chosen, known) &&
    cap !== undefined &&
    capProblem === undefined &&
    daily !== undefined &&
    dailyProblem === undefined &&
    !nothingToSpend &&
    (generates || appAddress !== undefined) &&
    (asking === undefined || checked === asking) &&
    !underWay;

  /**
   * Everything the approval needs is taken from the form here. The form can change, or go, before it is mined.
   *
   * The session id comes from the receipt's own event, never from a count read afterwards: another buyer
   * opening a session between the two reads would hand this buyer the wrong id, and the id is half of the
   * session string.
   */
  function approve(): void {
    if (chosen === undefined || cap === undefined || daily === undefined) return;
    const key = generates ? generateSessionKey() : undefined;
    const keyAddress = key?.address ?? appAddress;
    if (keyAddress === undefined) return;
    const { apiId: api, endpoint } = chosen;
    const toAgent = asking !== undefined;

    approvalStore.start(account, key !== undefined, async (onStep) => {
      const receipt = await send(
        config,
        async () => {
          // Encrypted for the vault, because the vault is what imports it with `fromExternal`.
          const { encryptedValues, inputProof } = await encrypt.mutateAsync({
            values: [
              { value: cap, type: "euint64" },
              { value: daily, type: "euint64" },
            ],
            contractAddress: deployment.vault,
            userAddress: account,
          });
          const expiresAt = expiryFromDays(days, BigInt(Math.floor(Date.now() / 1000)));
          return {
            address: deployment.vault,
            abi: VAULT_ABI,
            functionName: "openSession",
            args: [api, keyAddress, ...encryptedValues, inputProof, expiresAt],
          };
        },
        onStep,
      );
      const sessionId = sessionIdFromReceipt(receipt.logs, deployment.vault);
      if (sessionId === undefined) throw new Refused("That transaction did not open an app.");
      if (label.trim().length > 0) writeLabel(deployment.vault, sessionId, label);
      onOpened();
      return { session: key === undefined ? "" : sessionString(sessionId, key.privateKey), endpoint, toAgent };
    });
  }

  useEffect(() => {
    if (linked !== undefined) setApiId(linked.toString(10));
  }, [linked]);
  // The form gives way to something shorter, which leaves the page further down than the buyer was. What
  // is off the screen then is the key that is shown once.
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (shown !== null) card.current?.scrollIntoView({ block: "nearest" });
  }, [shown]);

  function finish(): void {
    approvalStore.clear(account);
    setLabel("");
    setCapTyped(undefined);
    setDailyInput("");
    setPastedAddress("");
    onDone();
  }

  if (shown?.toAgent === true) {
    return (
      <section className="card" ref={card}>
        <h2>Your agent is approved</h2>
        <p>Go back to it and tell it so. It finds the session by itself, and there is nothing to copy.</p>
        <button type="button" onClick={finish}>
          Done
        </button>
      </section>
    );
  }

  if (shown !== null) {
    const holdsKey = shown.session.length > 0;
    return (
      <section className="card" ref={card}>
        <h2>Your app is approved</h2>
        {holdsKey ? (
          <>
            <p className="notice warn">
              This key is shown once, so copy it now. Anyone with it can spend up to this app&apos;s limit until it
              expires or you revoke it.
            </p>
            <pre className="secret">{shown.session}</pre>
            <div className="buttons">
              <CopyButton text={shown.session} label="Copy the session string" />
              <button type="button" onClick={finish}>
                I have copied the key
              </button>
            </div>
          </>
        ) : (
          <>
            <p>That app signs with the key it already holds, so there is nothing here to copy.</p>
            <button type="button" onClick={finish}>
              Done
            </button>
          </>
        )}
        <div className="halves">
          {holdsKey ? (
            <div>
              <h3>With a program you already have</h3>
              <p className="small">
                The helper runs on your machine and signs what other programs send. Use{" "}
                <code>http://127.0.0.1:8402</code> in place of the seller&apos;s address.
              </p>
              <pre className="snippet">{HELPER_COMMANDS}</pre>
              <CopyButton text={HELPER_COMMANDS} label="Copy the commands" />
            </div>
          ) : null}
          <div>
            <h3>From your own code</h3>
            <pre className="snippet">
              {clientSnippet({ endpoint: shown.endpoint, chainId: deployment.chainId, vault: deployment.vault })}
            </pre>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="card" ref={card}>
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
          onDismiss={onDone}
        />
      )}
      {nothingToSpend && (
        <p className="notice warn">
          {balance === 0n
            ? "Your balance is empty, so an app approved now could spend nothing."
            : `Your balance is ${formatAmount(balance ?? 0n, TOKEN_DECIMALS)} cUSDC, which does not pay for one call.`}{" "}
          <a href="#/buyer/money">Add money first</a>
        </p>
      )}

      <div className="form-halves">
        <div>
          <h2>Who it pays</h2>
          <label>
            API
            <select value={apiId} onChange={(event) => setApiId(event.target.value)}>
              <option value="">Choose one</option>
              {[...listed, ...undescribed, ...offered].map((api) => (
                <option key={api.apiId.toString(10)} value={api.apiId.toString(10)}>
                  {api.check === "confirmed" ? "" : "Not confirmed: "}
                  {optionLabel(api)}
                  {api.active ? "" : " (paused)"}
                </option>
              ))}
            </select>
          </label>
          {providers.length === 0 ? (
            <p className="dim small">
              {readFailed
                ? "The list of APIs could not be read just now, so the picker is empty for want of an answer rather than for want of listings."
                : "No APIs are registered on this deployment yet."}
            </p>
          ) : null}

          {chosen !== undefined && (
            <div className="api-detail inset">
              <ProviderIdentity provider={chosen} explorer={deployment.explorer} />
              {needsWord(chosen.check) && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={known === chosen.apiId}
                    onChange={(event) => setKnown(event.target.checked ? chosen.apiId : undefined)}
                  />
                  I know who runs this listing, and that nothing has confirmed it
                </label>
              )}
              {chosen.names !== undefined && providers.some((api) => api.apiId === chosen.names) && (
                <button type="button" className="ghost" onClick={() => setApiId(String(chosen.names))}>
                  Choose #{chosen.names.toString(10)} instead
                </button>
              )}
              <p className="small">
                {priceText(chosen)}. The seller can change what a route costs, but this app can never cost more than
                your cap.
              </p>
              {chosen.active ? null : (
                <p className="notice err small">
                  This listing is paused by its owner. The vault refuses a new app on it. Sessions that are already open
                  keep working.
                </p>
              )}
            </div>
          )}

          {asking === undefined ? (
            <p className="small">
              <a href={chosen === undefined ? "#/providers" : `#/providers?api=${chosen.apiId}`}>
                {chosen === undefined ? "Compare the providers" : "See what it sells"}
              </a>
            </p>
          ) : null}
          {rest.length > 0 && !providers.some(({ check }) => check === "checking") ? (
            <label className="check">
              <input type="checkbox" checked={showRest} onChange={(event) => setShowRest(event.target.checked)} />
              Also list the {rest.length} that no site has confirmed
            </label>
          ) : null}
        </div>

        <div>
          <h2>What it may spend</h2>
          <AmountField label="Cap in cUSDC" value={capInput} onChange={setCapTyped} problem={capProblem} />
          {balance !== undefined && !nothingToSpend && cap !== undefined && cap > balance ? (
            <p className="notice warn small">
              Your balance is {formatAmount(balance, TOKEN_DECIMALS)} cUSDC, so that is all this app would get.
              Depositing more later does not add to it.
            </p>
          ) : null}

          <AmountField
            label="Most in one day, if you want a limit"
            value={dailyInput}
            onChange={setDailyInput}
            placeholder="No daily limit"
            problem={dailyProblem}
          />
          {limited && cap !== undefined && daily !== undefined && daily >= cap ? (
            <p className="dim small">That is not less than the cap, so it limits nothing.</p>
          ) : null}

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
                  Make one for this app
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
                  onChange={(event) => setPastedAddress(event.target.value.trim())}
                  placeholder="0x…"
                  aria-invalid={pastedAddress.length > 0 && pasted === undefined}
                />
              )}
              {mode === "address" && pastedAddress.length > 0 && pasted === undefined ? (
                <p className="notice err small">No app holds an address like that. Copy it again, all 42 characters.</p>
              ) : null}
            </fieldset>
          )}

          <label>
            Label, for you only
            <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="research agent" />
          </label>

          <button type="button" className="primary wide" disabled={!ready} onClick={approve}>
            {underWay ? STEP_LABEL[approval.step] : "Approve"}
          </button>
          <p className="dim small">
            The app gets the cap or your whole balance, whichever is smaller. A day ends at midnight UTC. Encrypting the
            amounts can take half a minute.
          </p>

          {approval === undefined || approval.step === "open" ? null : (
            <TxState
              explorer={deployment.explorer}
              pending={underWay}
              hash={approval.hash}
              error={approval.step === "failed" ? approval.error : undefined}
              waiting={WAITING}
            />
          )}
        </div>
      </div>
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
