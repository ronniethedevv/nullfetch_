import { useState } from "react";
import { shortAddress } from "../lib/format.ts";

/** An address, shortened, with a copy button. Copying is confirmed, briefly and quietly. */
export function AddressChip({ address, href }: { address: string; href?: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    } catch {
      // A browser that refuses clipboard access is not an error worth a dialog: the full address
      // is in the title attribute, so it can still be read and copied by hand.
      setCopied(false);
    }
  };

  return (
    <span className="row">
      {href === undefined ? (
        <span className="addr" title={address}>
          {shortAddress(address)}
        </span>
      ) : (
        <a className="addr" href={href} title={address} target="_blank" rel="noreferrer noopener">
          {shortAddress(address)}
        </a>
      )}
      <button className="quiet" onClick={() => void copy()} aria-label="Copy address">
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}
