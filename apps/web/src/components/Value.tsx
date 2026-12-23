import { useState } from "react";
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

export interface EncryptedAmountProps {
  value: bigint | undefined;
  decimals: number;
  /** Shown when the buyer holds a permit but this particular handle came back unreadable. */
  unreadable?: boolean;
  /** The decryption is in flight. Takes precedence: nothing is unreadable until an answer is in. */
  loading?: boolean;
}

/**
 * A revealed amount, or the reason there is none.
 *
 * `undefined` with a permit means the relayer returned nothing for that handle, which is not the
 * same as zero: the gate makes the same distinction, because treating an unreadable handle as 0
 * would read as "nothing spent".
 */
export function EncryptedAmount({ value, decimals, unreadable, loading }: EncryptedAmountProps): React.ReactElement {
  if (value !== undefined) return <span className="amount">{formatAmount(value, decimals, { group: true })}</span>;
  if (loading === true) return <span className="dim">reading it</span>;
  if (unreadable === true) return <span className="dim">not readable by this account</span>;
  return <HiddenValue />;
}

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
