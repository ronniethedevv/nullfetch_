import { useState } from "react";
import type { Amount } from "../lib/amounts.ts";
import { formatAmount } from "../lib/format.ts";

/**
 * An encrypted number, hidden until the buyer asks for it.
 *
 * Never renders a placeholder that could be read as a figure. Before a reveal it shows dimmed dots,
 * which is the UI spec's rule: a fake number on a money screen is worse than no number.
 */
export function HiddenValue({ label }: { label?: string }): React.ReactElement {
  return (
    <span className="hidden-value" role="img" aria-label={label ?? "hidden until you reveal it"}>
      ••••
    </span>
  );
}

/**
 * A revealed amount, or the reason there is none.
 *
 * Never a zero in place of a number that is not known: the gate makes the same distinction, because
 * treating one it could not read as 0 would read as "nothing spent".
 */
export function EncryptedAmount({ amount, decimals }: { amount: Amount; decimals: number }): React.ReactElement {
  if (typeof amount === "bigint") {
    return <span className="amount">{formatAmount(amount, decimals, { group: true })}</span>;
  }
  if (amount === "hidden") return <HiddenValue />;
  return <span className="dim">{WHY_NOT[amount]}</span>;
}

const WHY_NOT: Record<Exclude<Amount, bigint | "hidden">, string> = {
  reading: "reading it",
  waiting: "not ready yet",
  refused: "not readable by this account",
};

/** A copy button that says it worked. Addresses and session strings both need one. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }): React.ReactElement {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="ghost"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(
          () => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          },
          () => setDone(false),
        );
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}
