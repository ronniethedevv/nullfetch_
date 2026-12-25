import { useState, useEffect } from "react";
import { useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import type { Address } from "viem";
import { EncryptedAmount } from "../../components/Value.tsx";
import { TxState } from "../../components/Tx.tsx";
import type { Amount } from "../../lib/amounts.ts";
import { formatAmount, formatTimestamp, shortAddress, timeUntil } from "../../lib/format.ts";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import { CHAIN } from "../../config/rpc.ts";
import { VAULT_ABI, dailyAllowance, sessionStatus, spentPercent, statusLabel } from "../../lib/vault.ts";
import type { SessionStatus } from "../../lib/vault.ts";
import { readLabels } from "../../lib/labels.ts";
import type { ApiWithId, SessionWithId } from "../../hooks/useVaultReads.ts";
import type { Reveal } from "../../hooks/useReveal.ts";
import type { Deployment } from "../../lib/deployment.ts";

/** Where a session is in its life, in a word. */
const STATUS_PILL: Record<SessionStatus["kind"], { text: string; className: string }> = {
  live: { text: "Active", className: "pill ok" },
  settling: { text: "Settling", className: "pill warn" },
  closeable: { text: "Ready to return", className: "pill" },
  closed: { text: "Returned", className: "pill" },
};

/**
 * One row per app the buyer has approved.
 *
 * Set aside, spent and left are all encrypted and stay hidden until the buyer reveals them, under
 * the same permit as the balance. "Left" is computed from the two revealed numbers rather than
 * read from the chain, because the contract stores no such value; it saturates at zero so a
 * settlement that has landed but not yet been re-read can never show a negative.
 */
export function AppsCard({
  deployment,
  sessions,
  apis,
  grace,
  reveal,
  onChanged,
  reading,
  readFailed,
}: {
  deployment: Deployment;
  sessions: SessionWithId[];
  apis: ApiWithId[];
  grace: bigint | undefined;
  reveal: Reveal;
  onChanged: () => void;
  /** The first read is not back, so an empty list means nothing. */
  reading: boolean;
  /** The read failed, and an empty list means nothing either. */
  readFailed: boolean;
}): React.ReactElement {
  const labels = readLabels();
  const write = useWriteContract();
  // The wallet returns a hash on broadcast, so neither the success line nor the refetch may hang
  // off the send. A refetch at that moment re-reads pre-transaction state, which left "Done" next
  // to a row that still said the session was live.
  const receipt = useWaitForTransactionReceipt({ hash: write.data });
  const settled = receipt.data?.status === "success" ? write.data : undefined;
  useEffect(() => {
    if (settled !== undefined) {
      onChanged();
    }
  }, [settled, onChanged]);
  const [confirming, setConfirming] = useState<bigint | null>(null);
  const now = BigInt(Math.floor(Date.now() / 1000));

  if (sessions.length === 0) {
    return (
      <section className="card w7">
        <h2>Your apps</h2>
        <p className="dim">
          {readFailed
            ? "Your apps could not be read just now, so this list is unknown rather than empty."
            : reading
              ? "Reading your apps."
              : "No apps yet. Approve one and it appears here."}
        </p>
      </section>
    );
  }

  return (
    <section className="card w7">
      <h2>Your apps</h2>
      <ul className="app-rows">
        {sessions.map((session) => {
          const api = apis.find((entry) => entry.apiId === session.apiId);
          // Without GRACE the settling window is unknown, so the row says live or closed and
          // offers no button rather than guessing a deadline.
          const status = grace === undefined ? undefined : sessionStatus(session, now, grace);
          // A number that was never written reads as 0 without a permit. Until there is one, all three stay dots.
          const setAside = reveal.unlocked ? reveal.read(session.setAside) : "hidden";
          const spent = reveal.unlocked ? reveal.read(session.spent) : "hidden";
          const percent = spentPercent(setAside, spent);
          const daily =
            reveal.unlocked && status?.kind === "live" ? dailyAllowance(session, reveal.read, Number(now)) : undefined;

          return (
            <li key={session.sessionId.toString(10)} className="app-row">
              <div className="row-head">
                <h3>{labels[session.sessionId.toString(10)] ?? `Session ${session.sessionId.toString(10)}`}</h3>
                {status === undefined ? (
                  <span className="pill">{session.closed ? "Returned" : "Active"}</span>
                ) : (
                  <span className={STATUS_PILL[status.kind].className}>{STATUS_PILL[status.kind].text}</span>
                )}
              </div>

              <p className="dim small">
                {api?.name ?? `API ${session.apiId.toString(10)}`}. Key {shortAddress(session.sessionKey)}.{" "}
                {/* Past tense once the time has passed: "Expires" beside a date three hours ago
                    reads as a session that is still running. */}
                {session.expiresAt > now ? "Expires" : "Expired"} {formatTimestamp(session.expiresAt)}.
              </p>

              <dl className="figures">
                <div>
                  <dt>Set aside</dt>
                  <dd>
                    <EncryptedAmount amount={setAside} decimals={TOKEN_DECIMALS} />
                  </dd>
                </div>
                <div>
                  <dt>Spent</dt>
                  <dd>
                    <EncryptedAmount amount={spent} decimals={TOKEN_DECIMALS} />
                  </dd>
                </div>
                <div>
                  <dt>Left</dt>
                  <dd>
                    <EncryptedAmount amount={remaining(setAside, spent)} decimals={TOKEN_DECIMALS} />
                  </dd>
                </div>
              </dl>

              <div className="meter" aria-hidden="true">
                {percent === undefined ? null : <i style={{ width: `${percent}%` }} />}
              </div>

              {daily === undefined ? null : (
                <p className="small">
                  At most {formatAmount(daily.limit, TOKEN_DECIMALS)} cUSDC a day, with{" "}
                  {formatAmount(daily.left, TOKEN_DECIMALS)} left until midnight UTC.
                </p>
              )}

              {/* The pill says the rest. This one is waiting on someone, so it says who and until when. */}
              {status?.kind !== "settling" ? null : (
                <p className="small">
                  {statusLabel(status, (at) => `${formatTimestamp(at)} (${timeUntil(new Date(Number(at) * 1000))})`)}
                </p>
              )}

              {status?.kind === "live" &&
                (confirming === session.sessionId ? (
                  <div className="confirm">
                    <p className="small">
                      The gate stops serving the app a few seconds after this lands on chain, or within about a minute
                      if it loses sight of the chain. Once the seller&apos;s settlement window has passed, you can
                      return what is left to your balance.
                    </p>
                    <div className="buttons">
                      <button
                        type="button"
                        className="danger"
                        onClick={() => {
                          setConfirming(null);
                          write.writeContract({
                            address: deployment.vault,
                            abi: VAULT_ABI,
                            functionName: "revokeSession",
                            args: [session.sessionId],
                            chainId: CHAIN.id,
                          });
                        }}
                      >
                        Revoke it
                      </button>
                      <button type="button" className="ghost" onClick={() => setConfirming(null)}>
                        Keep it
                      </button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="ghost" onClick={() => setConfirming(session.sessionId)}>
                    Revoke
                  </button>
                ))}

              {status?.kind === "closeable" && (
                <button
                  type="button"
                  onClick={() =>
                    write.writeContract({
                      address: deployment.vault,
                      abi: VAULT_ABI,
                      functionName: "closeSession",
                      args: [session.sessionId],
                      chainId: CHAIN.id,
                    })
                  }
                >
                  Return to balance
                </button>
              )}
            </li>
          );
        })}
      </ul>

      <TxState
        explorer={deployment.explorer}
        hash={write.data}
        pending={write.isPending || receipt.isLoading}
        error={write.error ?? receipt.error}
        mined={receipt.data?.status}
        done="Done"
      />
    </section>
  );
}

/**
 * `setAside - spent`, floored at zero, or why it is not known.
 *
 * The chain's own arithmetic saturates for the same reason: an encrypted subtraction that went
 * below zero would wrap to an enormous number, and here a negative would read as a buyer owing
 * money they do not owe.
 */
export function remaining(setAside: Amount, spent: Amount): Amount {
  if (typeof setAside !== "bigint") return setAside;
  if (typeof spent !== "bigint") return spent;
  return spent >= setAside ? 0n : setAside - spent;
}
