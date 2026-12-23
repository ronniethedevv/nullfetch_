import { getAddress, isAddress, zeroAddress } from "viem";
import type { Address } from "viem";

/**
 * The agent a link asks for a budget for: `#/buyer?app=0x...`.
 *
 * The address is all a link can say. Anyone can write one and send it to anyone, so an amount, an API
 * or a name in it would be a stranger filling in the form. What is not an address is `"damaged"`
 * rather than nothing, or a link cut short in a chat window would look like it had worked.
 */
export function agentFromHash(hash: string): Address | "damaged" | undefined {
  const query = hash.split("?")[1];
  const app = query === undefined ? null : new URLSearchParams(query).get("app");
  if (app === null) return undefined;
  // Strict, so an address with a mistyped letter in it fails its checksum here.
  return isAddress(app) && app !== zeroAddress ? getAddress(app) : "damaged";
}
