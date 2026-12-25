import type { Reveal } from "../hooks/useReveal.ts";
import { plainError } from "./Tx.tsx";

/**
 * Says why some numbers are missing after Show was pressed.
 *
 * A number that has just changed cannot be read until Zama's network has worked out what it is. That
 * is seconds on most days and has been over an hour on testnet, and without a word about it a buyer
 * sees a gap where their money should be.
 */
export function RevealNotice({ reveal }: { reveal: Reveal }): React.ReactElement | null {
  if (reveal.error !== null) return <p className="notice err">{plainError(reveal.error)}</p>;
  if (!reveal.waiting) return null;
  return (
    <p className="notice">
      Zama&apos;s network has not made every number here readable yet, or it cannot be reached. The first is normal for
      a while after a number changes. This page keeps asking, so there is nothing to press.
    </p>
  );
}
