import { useEffect, useRef, useState } from "react";
import { useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { useEncrypt } from "@zama-fhe/react-sdk";
import type { Address, Hex } from "viem";
import { TxState } from "../../components/Tx.tsx";
import { CHAIN } from "../../config/rpc.ts";
import type { SessionWithId } from "../../hooks/useVaultReads.ts";
import type { Deployment } from "../../lib/deployment.ts";
import { formatAmount, parseAmount, shortAddress } from "../../lib/format.ts";
import { checkReceipt } from "../../lib/receipt.ts";
import type { CheckedReceipt, ReceiptProblem } from "../../lib/receipt.ts";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import { VAULT_ABI } from "../../lib/vault.ts";
import type { Api } from "../../lib/vault.ts";

/**
 * Pays a buyer back, out of what this seller has earned.
 *
 * It goes by session and not by wallet, because a session is what both sides can name, and the vault knows whose it
 * is. A receipt the buyer sent can fill the form in, once it has been checked. The seller decides either way: nobody
 * can make a refund happen, and there is nobody here to appeal to.
 */
export function RefundCard({
  deployment,
  account,
  mine,
  sessions,
  hasRevenue,
  onRefunded,
}: {
  deployment: Deployment;
  account: Address;
  mine: (Api & { apiId: bigint })[];
  sessions: SessionWithId[];
  /** Whether this account has ever earned anything. */
  hasRevenue: boolean;
  onRefunded: () => void;
}): React.ReactElement {
  const [sessionInput, setSessionInput] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [checked, setChecked] = useState<CheckedReceipt | ReceiptProblem | undefined>(undefined);

  const encrypt = useEncrypt();
  const write = useWriteContract();
  const mined = useWaitForTransactionReceipt({ hash: write.data });
  const done = mined.data?.status === "success" ? write.data : undefined;
  useEffect(() => {
    if (done !== undefined) onRefunded();
  }, [done, onRefunded]);

  const session = sessions.find(({ sessionId }) => sessionId.toString(10) === sessionInput.trim());
  const api = mine.find(({ apiId }) => apiId === session?.apiId);
  const amount = parseAmount(amountInput, TOKEN_DECIMALS);
  const busy = encrypt.isPending || write.isPending || mined.isLoading;

  const latest = useRef("");
  async function check(text: string): Promise<void> {
    latest.current = text;
    if (text.trim() === "") return setChecked(undefined);
    const result = await checkReceipt(text, { chainId: deployment.chainId, vault: deployment.vault, mine, sessions });
    // What was pasted since then is what counts.
    if (latest.current !== text) return;
    setChecked(result);
    if ("problem" in result) return;
    setSessionInput(result.sessionId.toString(10));
    setAmountInput(formatAmount(result.cost, TOKEN_DECIMALS));
  }

  return (
    <section className="card">
      <h2>Give money back</h2>
      <p>
        Pays a buyer from your revenue, into their NullFetch balance. The chain shows that you did, and only the two of
        you can read how much.
      </p>

      <div className="form-halves">
        <div>
          <label>
            The buyer&apos;s receipt, if they sent one
            <textarea rows={6} spellCheck={false} onChange={(event) => void check(event.target.value)} />
          </label>
          {checked === undefined ? null : "problem" in checked ? (
            <p className="notice err small">{checked.problem}</p>
          ) : (
            <p className="notice ok small">
              Yours. {checked.receipt.request.method} <code>{checked.receipt.request.path}</code> answered{" "}
              {checked.receipt.answer.status} on {new Date(checked.receipt.answer.servedAt * 1000).toLocaleString()},
              and{" "}
              {checked.cost === 0n
                ? "was not charged, so there is nothing to pay back for it."
                : `cost ${formatAmount(checked.cost, TOKEN_DECIMALS)} cUSDC. Nothing stops a receipt being sent to you twice, so check that you have not paid it back already.`}
            </p>
          )}
        </div>
        <div>
          <label>
            Session number
            <input inputMode="numeric" value={sessionInput} onChange={(event) => setSessionInput(event.target.value)} />
          </label>
          {sessionInput.trim() === "" ? null : session === undefined || api === undefined ? (
            <p className="notice err small">None of your APIs has a session with that number.</p>
          ) : (
            <p className="dim small">
              {api.name}, for {shortAddress(session.buyer)}
            </p>
          )}

          <label>
            Amount in cUSDC
            <input
              inputMode="decimal"
              value={amountInput}
              onChange={(event) => setAmountInput(event.target.value)}
              aria-invalid={amountInput.length > 0 && amount === undefined}
            />
          </label>
          <p className="dim small">
            {hasRevenue
              ? "If your revenue is less than this, what is there goes back and nothing more."
              : "You have earned nothing yet, so there is nothing to give back from."}
          </p>

          <button
            type="button"
            className="wide"
            disabled={busy || !hasRevenue || api === undefined || amount === undefined || amount === 0n}
            onClick={() => {
              if (session === undefined || amount === undefined) return;
              write.reset();
              encrypt.mutate(
                {
                  values: [{ value: amount, type: "euint64" }],
                  contractAddress: deployment.vault,
                  userAddress: account,
                },
                {
                  onSuccess: ({ encryptedValues: [encrypted], inputProof }) => {
                    if (encrypted === undefined) return;
                    write.writeContract({
                      address: deployment.vault,
                      abi: VAULT_ABI,
                      functionName: "refund",
                      args: [session.sessionId, encrypted as Hex, inputProof],
                      chainId: CHAIN.id,
                    });
                  },
                },
              );
            }}
          >
            {encrypt.isPending ? "Encrypting the amount" : "Give it back"}
          </button>
        </div>
      </div>

      <TxState
        explorer={deployment.explorer}
        hash={write.data}
        pending={write.isPending || mined.isLoading}
        error={encrypt.error ?? write.error ?? mined.error}
        mined={mined.data?.status}
        done="Paid back"
      />
    </section>
  );
}
