import { useId } from "react";
import { amountProblem } from "../lib/format.ts";
import { TOKEN_DECIMALS } from "../lib/token.ts";

/** A box for an amount, which says what is wrong with what is in it. */
export function AmountField({
  label,
  value,
  onChange,
  placeholder,
  problem = amountProblem(value, TOKEN_DECIMALS),
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** What the card has against the amount, when it is a fine number and still no good. */
  problem?: string | undefined;
}): React.ReactElement {
  const id = useId();
  return (
    <>
      <label>
        {label}
        <input
          inputMode="decimal"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          aria-invalid={problem !== undefined}
          aria-describedby={problem === undefined ? undefined : id}
        />
      </label>
      {problem === undefined ? null : (
        <p id={id} className="notice err small">
          {problem}
        </p>
      )}
    </>
  );
}
