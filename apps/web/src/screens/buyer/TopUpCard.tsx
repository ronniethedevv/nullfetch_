import { useEffect, useState } from "react";
import { useReadContract } from "wagmi";
import { useShield, useConfidentialTransferAndCall } from "@zama-fhe/react-sdk";
import type { Address } from "viem";
import { AmountField } from "../../components/AmountField.tsx";
import { TxState } from "../../components/Tx.tsx";
import { amountProblem, formatAmount, parseAmount } from "../../lib/format.ts";
import { usePermit } from "../../hooks/usePermit.ts";
import { useSend } from "../../hooks/useSend.ts";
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
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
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
  onChanged,
}: {
  deployment: Deployment;
  account: Address;
  /** Something moved, so what the page read is out of date. */
  onChanged: () => void;
}): React.ReactElement {
  const [wrapInput, setWrapInput] = useState("10");
  const [depositInput, setDepositInput] = useState("5");

  const { underlying } = deployment;
  const mint = useSend(onChanged);
  /** Public, like everything about this token, so it needs no signature. */
  const { data: held } = useReadContract({
    address: underlying,
    abi: USDC_ABI,
    functionName: "balanceOf",
    args: [account],
    query: { enabled: underlying !== undefined },
  });
  // These two resolve once the transaction is mined and throw if it reverted, so having data at all
  // is the chain's answer and not the wallet's.
  const shield = useShield({ address: deployment.token });
  const deposit = useConfidentialTransferAndCall({ address: deployment.token });
  // The transfer reads the buyer's own balance first and would ask for this by itself, at the same
  // time as anything else on the page that wants one. Asked for here, it waits its turn.
  const permit = usePermit();

  const converted = shield.data?.txHash;
  const deposited = deposit.data?.txHash;
  useEffect(() => {
    if (converted !== undefined || deposited !== undefined) onChanged();
  }, [converted, deposited, onChanged]);

  const wrapAmount = parseAmount(wrapInput, TOKEN_DECIMALS);
  const depositAmount = parseAmount(depositInput, TOKEN_DECIMALS);
  const wrapProblem =
    amountProblem(wrapInput, TOKEN_DECIMALS) ??
    (held !== undefined && wrapAmount !== undefined && wrapAmount > held
      ? held === 0n
        ? "You hold no test USDC yet. Mint some first."
        : `You hold ${formatAmount(held, TOKEN_DECIMALS)} test USDC. Mint more first, or enter less.`
      : undefined);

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
            disabled={mint.state.pending || underlying === undefined}
            onClick={() => {
              if (underlying === undefined) return;
              mint.send({ address: underlying, abi: USDC_ABI, functionName: "mint", args: [account, FAUCET_AMOUNT] });
            }}
          >
            Mint 100 test USDC
          </button>
          <TxState explorer={deployment.explorer} {...mint.state} done="100 test USDC minted" />
        </li>

        <li className="inset">
          <b className="idx" aria-hidden="true">
            02
          </b>
          <h3>Convert to cUSDC</h3>
          <p className="dim small">
            Your wallet asks twice, once to allow it and once to convert.
            {held === undefined ? "" : ` You hold ${formatAmount(held, TOKEN_DECIMALS, { group: true })} test USDC.`}
          </p>
          <AmountField label="Amount" value={wrapInput} onChange={setWrapInput} problem={wrapProblem} />
          <button
            type="button"
            className="ghost"
            disabled={wrapAmount === undefined || wrapProblem !== undefined || shield.isPending}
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
            mined={shield.data !== undefined}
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
          <AmountField label="Amount" value={depositInput} onChange={setDepositInput} />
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
            mined={deposit.data !== undefined}
            done="Deposited"
          />
        </li>
      </ol>

      <p className="notice">The amount you convert is public. Deposits and everything after are encrypted.</p>
    </section>
  );
}
