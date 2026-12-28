import { formatUnits } from "viem";
import type { Call } from "./helper.ts";

/** What cUSDC reports on chain 97. */
const TOKEN_DECIMALS = 6;

/**
 * Turns each call into a line, with what has been charged since this began.
 *
 * The total adds up what the seller's own answers said, so whoever pays can compare it with what the web app shows
 * was taken. A call that may have been charged is marked, and is not in the total.
 *
 * @param pricePerCall  The session's price. When it is not known, the total is a multiple of it.
 */
export function createReport(pricePerCall: bigint | undefined): (call: Call) => string {
  let total = 0n;

  return ({ method, path, status, units }) => {
    const cost = typeof units === "string" ? units : units === 0 ? "free" : `x${units}`;
    const line = `${status ?? "---"}  ${cost.padEnd(7)}  ${method} ${printable(path)}`;
    if (units === "unclear") return `${line}  (may have been charged)\n`;
    if (units === "held") return `${line}  (over a limit, not sent)\n`;
    if (units === "unsent") return `${line}  (no way through the mixnet, not sent)\n`;
    if (units === "refused" || units === 0) return `${line}\n`;
    total += BigInt(units);
    const all = pricePerCall === undefined ? `x${total}` : `${formatUnits(total * pricePerCall, TOKEN_DECIMALS)} cUSDC`;
    return `${line}  (${all} so far)\n`;
  };
}

/** Without the characters a terminal acts on: a path comes from a program, and a name on chain from whoever registered it. */
export function printable(text: string): string {
  return text.replace(/\p{C}/gu, "");
}
