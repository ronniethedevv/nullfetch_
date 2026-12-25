import { useRef, useState } from "react";
import { useEncrypt } from "@zama-fhe/react-sdk";
import type { Address } from "viem";
import { AmountField } from "../../components/AmountField.tsx";
import { TxState } from "../../components/Tx.tsx";
import { useSend } from "../../hooks/useSend.ts";
import type { SessionWithId } from "../../hooks/useVaultReads.ts";
import type { Deployment } from "../../lib/deployment.ts";
import { amountProblem, formatAmount, parseAmount, shortAddress } from "../../lib/format.ts";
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
  const [receiptInput, setReceiptInput] = useState("");
  const [sessionInput, setSessionInput] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [checked, setChecked] = useState<CheckedReceipt | ReceiptProblem | undefined>(undefined);

  const encrypt = useEncrypt();
  const refund = useSend(() => {
    // Emptied, or a second press would pay it twice.
    void check("");
    setSessionInput("");
    setAmountInput("");
    onRefunded();
  });

  const session = sessions.find(({ sessionId }) => sessionId.toString(10) === sessionInput.trim());
  const api = mine.find(({ apiId }) => apiId === session?.apiId);
  const amount = parseAmount(amountInput, TOKEN_DECIMALS);

  const latest = useRef("");
  async function check(text: string): Promise<void> {
    latest.current = text;
    setReceiptInput(text);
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
            <textarea
              rows={6}
              spellCheck={false}
              value={receiptInput}
              onChange={(event) => void check(event.target.value)}
            />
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

          <AmountField label="Amount in cUSDC" value={amountInput} onChange={setAmountInput} />
          <p className="dim small">
            {hasRevenue
              ? "If your revenue is less than this, what is there goes back and nothing more."
              : "You have earned nothing yet, so there is nothing to give back from."}
          </p>

          <button
            type="button"
            className="wide"
            disabled={
              refund.state.pending ||
              !hasRevenue ||
              api === undefined ||
              amount === undefined ||
              amountProblem(amountInput, TOKEN_DECIMALS) !== undefined
            }
            onClick={() => {
              if (session === undefined || amount === undefined) return;
              refund.send(async () => {
                const { encryptedValues, inputProof } = await encrypt.mutateAsync({
                  values: [{ value: amount, type: "euint64" }],
                  contractAddress: deployment.vault,
                  userAddress: account,
                });
                return {
                  address: deployment.vault,
                  abi: VAULT_ABI,
                  functionName: "refund",
                  args: [session.sessionId, ...encryptedValues, inputProof],
                };
              });
            }}
          >
            {refund.step === "preparing" ? "Encrypting the amount" : "Give it back"}
          </button>
        </div>
      </div>

      <TxState
        explorer={deployment.explorer}
        {...refund.state}
        waiting="Encrypting the amount. This can take half a minute, and then your wallet asks you to send it."
        done="Paid back"
      />
    </section>
  );
}
