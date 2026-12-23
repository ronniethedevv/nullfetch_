import { useEffect, useState } from "react";
import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { useShield, useConfidentialTransferAndCall } from "@zama-fhe/react-sdk";
import type { Address } from "viem";
import { TxState } from "../../components/Tx.tsx";
import { parseAmount } from "../../lib/format.ts";
import { CHAIN } from "../../config/rpc.ts";
import { usePermit } from "../../hooks/usePermit.ts";
import { FAUCET_AMOUNT, TOKEN_DECIMALS } from "../../lib/token.ts";
import type { Deployment } from "../../lib/deployment.ts";

/** USDCMock's `mint` is public and takes no role, which is what makes a one-tap faucet possible. */
const USDC_ABI = [
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
] as const;

/**
 * Topping up, in the three steps it actually takes.
 *
 * They are separate because each one is a transaction and each one means something different to a
 * buyer's privacy. Minting and converting are public ERC-20 movements. The deposit is the step
 * after which nothing about the amount is public again, and the note under the card says so
 * rather than leaving a buyer to assume the whole flow was private.
 */
export function TopUpCard({
  deployment,
  account,
  onDeposited,
}: {
  deployment: Deployment;
  account: Address;
  onDeposited: () => void;
}): React.ReactElement {
  const [wrapInput, setWrapInput] = useState("10");
  const [depositInput, setDepositInput] = useState("5");

  const mint = useWriteContract();
  const mintReceipt = useWaitForTransactionReceipt({ hash: mint.data });
  // These two resolve once the transaction is mined and throw if it reverted, so having data at all
  // is the chain's answer and not the wallet's.
  const shield = useShield({ address: deployment.token });
  const deposit = useConfidentialTransferAndCall({ address: deployment.token });
  // The transfer reads the buyer's own balance first and would ask for this by itself, at the same
  // time as anything else on the page that wants one. Asked for here, it waits its turn.
  const permit = usePermit();

  const deposited = deposit.data?.txHash;
  useEffect(() => {
    if (deposited !== undefined) onDeposited();
  }, [deposited, onDeposited]);

  const wrapAmount = parseAmount(wrapInput, TOKEN_DECIMALS);
  const depositAmount = parseAmount(depositInput, TOKEN_DECIMALS);

  return (
    <section className="card">
      <h2>Top up</h2>

      <ol className="steps">
        <li className="inset">
          <b className="idx" aria-hidden="true">
            01
          </b>
          <h3>Get test USDC</h3>
          <p className="dim small">The demo token mints on request. There is no faucet queue.</p>
          <button
            type="button"
            className="ghost"
            disabled={mint.isPending || mintReceipt.isLoading || deployment.underlying === undefined}
            onClick={() => {
              if (deployment.underlying === undefined) return;
              mint.writeContract({
                address: deployment.underlying,
                abi: USDC_ABI,
                functionName: "mint",
                args: [account, FAUCET_AMOUNT],
                chainId: CHAIN.id,
              });
            }}
          >
            Mint 100 test USDC
          </button>
          <TxState
            explorer={deployment.explorer}
            hash={mint.data}
            pending={mint.isPending || mintReceipt.isLoading}
            error={mint.error ?? mintReceipt.error}
            mined={mintReceipt.data?.status}
            done="100 test USDC minted"
          />
        </li>

        <li className="inset">
          <b className="idx" aria-hidden="true">
            02
          </b>
          <h3>Convert to cUSDC</h3>
          <label>
            Amount
            <input
              inputMode="decimal"
              value={wrapInput}
              onChange={(event) => setWrapInput(event.target.value)}
              aria-invalid={wrapAmount === undefined}
            />
          </label>
          <button
            type="button"
            className="ghost"
            disabled={wrapAmount === undefined || wrapAmount === 0n || shield.isPending}
            onClick={() => {
              if (wrapAmount === undefined) return;
              shield.mutate({ amount: wrapAmount });
            }}
          >
            Convert
          </button>
          <TxState
            explorer={deployment.explorer}
            hash={shield.data?.txHash}
            pending={shield.isPending}
            error={shield.error}
            mined={shield.data === undefined ? undefined : "success"}
            done="Converted to cUSDC"
          />
        </li>

        <li className="inset">
          <b className="idx" aria-hidden="true">
            03
          </b>
          <h3>Deposit into NullFetch</h3>
          <p className="dim small">
            Your wallet may ask for a signature first, which reads your own cUSDC balance and spends nothing.
          </p>
          <label>
            Amount
            <input
              inputMode="decimal"
              value={depositInput}
              onChange={(event) => setDepositInput(event.target.value)}
              aria-invalid={depositAmount === undefined}
            />
          </label>
          <button
            type="button"
            className="ghost"
            disabled={depositAmount === undefined || depositAmount === 0n || permit.isPending || deposit.isPending}
            onClick={() => {
              if (depositAmount === undefined) return;
              // The vault credits the buyer from its ERC-7984 receiver hook, so the deposit is one
              // transfer with no separate approval and no operator grant.
              permit.mutate([deployment.token], {
                onSuccess: () => deposit.mutate({ to: deployment.vault, amount: depositAmount, data: "0x" }),
              });
            }}
          >
            Deposit
          </button>
          <TxState
            explorer={deployment.explorer}
            hash={deposit.data?.txHash}
            pending={permit.isPending || deposit.isPending}
            error={permit.error ?? deposit.error}
            waiting="Checking your balance and encrypting the amount. This can take half a minute, and then your wallet asks you to send it."
            mined={deposit.data === undefined ? undefined : "success"}
            done="Deposited"
          />
        </li>
      </ol>

      <p className="notice">The amount you convert is public. Deposits and everything after are encrypted.</p>
    </section>
  );
}
