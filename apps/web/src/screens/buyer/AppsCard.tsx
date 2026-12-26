import { useState } from "react";
import { EncryptedAmount } from "../../components/Value.tsx";
import { TxState } from "../../components/Tx.tsx";
import type { Amount } from "../../lib/amounts.ts";
import { formatAmount, formatTimestamp, shortAddress, timeUntil } from "../../lib/format.ts";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import { useNow } from "../../hooks/useNow.ts";
import { useSend } from "../../hooks/useSend.ts";
import type { Sending } from "../../hooks/useSend.ts";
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
 * Every app the buyer has approved. The ones whose money is back in the balance are folded away: there is nothing
 * left to do about them, and after a few months they would be most of the page.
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
  const labels = readLabels(deployment.vault);
  const change = useSend(onChanged);
  /** The last row a button was pressed on, which is where its result belongs. */
  const [changing, setChanging] = useState<{ sessionId: bigint; done: string } | undefined>(undefined);
  const now = useNow();

  const row = (session: SessionWithId): React.ReactElement => (
    <AppRow
      key={session.sessionId.toString(10)}
      session={session}
      name={labels[session.sessionId.toString(10)] ?? `Session ${session.sessionId.toString(10)}`}
      api={apis.find((entry) => entry.apiId === session.apiId)?.name ?? `API ${session.apiId.toString(10)}`}
      now={now}
      grace={grace}
      reveal={reveal}
      busy={change.state.pending}
      result={changing?.sessionId === session.sessionId ? { ...change.state, done: changing.done } : undefined}
      explorer={deployment.explorer}
      onAct={(functionName, done) => {
        setChanging({ sessionId: session.sessionId, done });
        change.send({ address: deployment.vault, abi: VAULT_ABI, functionName, args: [session.sessionId] });
      }}
    />
  );
  // One that has just been returned stays where the button was, with the result under it.
  const finished = sessions.filter(({ closed, sessionId }) => closed && sessionId !== changing?.sessionId);
  const current = sessions.filter((session) => !finished.includes(session));

  return (
    <section className="card">
      <div className="spread">
        <h2>Your apps</h2>
        <a className="btn primary" href="#/buyer/approve">
          Approve an app
        </a>
      </div>
      {current.length > 0 ? (
        <ul className="app-rows">{current.map(row)}</ul>
      ) : (
        <p className="dim">
          {readFailed
            ? "Your apps could not be read just now, so this list is unknown rather than empty."
            : reading
              ? "Reading your apps."
              : finished.length > 0
                ? "None at the moment."
                : "No apps yet. Approve one and it appears here."}
        </p>
      )}
      {finished.length === 0 ? null : (
        <details className="more">
          <summary>
            {finished.length} finished {finished.length === 1 ? "app" : "apps"}
          </summary>
          <ul className="app-rows">{finished.map(row)}</ul>
        </details>
      )}
    </section>
  );
}

/**
 * One approved app.
 *
 * Set aside, spent and left are all encrypted and stay hidden until the buyer reveals them, under
 * the same permit as the balance. "Left" is computed from the two revealed numbers rather than
 * read from the chain, because the contract stores no such value; it saturates at zero so a
 * settlement that has landed but not yet been re-read can never show a negative.
 */
function AppRow({
  session,
  name,
  api,
  now,
  grace,
  reveal,
  busy,
  result,
  explorer,
  onAct,
}: {
  session: SessionWithId;
  name: string;
  api: string;
  now: bigint;
  grace: bigint | undefined;
  reveal: Reveal;
  busy: boolean;
  /** How the button last pressed on this row is getting on. */
  result: (Sending["state"] & { done: string }) | undefined;
  explorer: string;
  onAct: (functionName: "revokeSession" | "closeSession", done: string) => void;
}): React.ReactElement {
  const [confirming, setConfirming] = useState(false);
  // Without GRACE the settling window is unknown, so the row says live or closed and
  // offers no button rather than guessing a deadline.
  const status = grace === undefined ? undefined : sessionStatus(session, now, grace);
  const pill = STATUS_PILL[status?.kind ?? (session.closed ? "closed" : "live")];
  // A number that was never written reads as 0 without a permit. Until there is one, all three stay dots.
  const setAside = reveal.unlocked ? reveal.read(session.setAside) : "hidden";
  const spent = reveal.unlocked ? reveal.read(session.spent) : "hidden";
  const percent = spentPercent(setAside, spent);
  const daily =
    reveal.unlocked && status?.kind === "live" ? dailyAllowance(session, reveal.read, Number(now)) : undefined;

  return (
    <li className="app-row beside">
      <div>
        <div className="row-head">
          <h3>{name}</h3>
          <span className={status === undefined ? "pill" : pill.className}>{pill.text}</span>
        </div>
        <p className="dim small">
          {api}. Key {shortAddress(session.sessionKey)}.
          {/* Only while it still matters: beside an app that was revoked, a date to come reads as one that runs on. */}
          {status !== undefined && status.kind !== "live"
            ? null
            : ` ${session.expiresAt > now ? "Expires" : "Expired"} ${formatTimestamp(session.expiresAt)}.`}
        </p>

        {/* The pill says the rest. This one is waiting on someone, so it says who and until when. */}
        {status?.kind !== "settling" ? null : (
          <p className="small">
            {statusLabel(status, (at) => `${formatTimestamp(at)} (${timeUntil(new Date(Number(at) * 1000))})`)}
          </p>
        )}

        {status?.kind !== "live" ? null : confirming ? (
          <div className="confirm">
            <p className="small">
              The gate stops serving the app a few seconds after this lands on chain, or within about a minute if it
              loses sight of the chain. Once the seller&apos;s settlement window has passed, you can return what is left
              to your balance.
            </p>
            <div className="buttons">
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setConfirming(false);
                  onAct("revokeSession", "Revoked");
                }}
              >
                Revoke it
              </button>
              <button type="button" className="ghost" onClick={() => setConfirming(false)}>
                Keep it
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="ghost" disabled={busy} onClick={() => setConfirming(true)}>
            Revoke
          </button>
        )}

        {status?.kind === "closeable" && (
          <button type="button" disabled={busy} onClick={() => onAct("closeSession", "Returned to your balance")}>
            Return to balance
          </button>
        )}

        {result === undefined ? null : <TxState explorer={explorer} {...result} />}
      </div>

      <div>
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
      </div>
    </li>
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
