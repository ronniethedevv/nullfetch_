import { getAddress, isAddress, zeroAddress } from "viem";
import type { Address } from "viem";

/**
 * The listing a link points at: `#/providers?api=10`, or `#/buyer?api=10` to start approving it.
 *
 * A provider puts one on their own site, and anyone else can write one too, so it only chooses. The page
 * shows whose listing it is and whether their site says so, exactly as if it had been picked by hand.
 *
 * Never together with an agent's address. That link comes from whoever wants to be paid out of the budget,
 * so it does not get to say where the budget goes as well.
 */
export function apiFromHash(hash: string): bigint | undefined {
  const query = new URLSearchParams(hash.split("?")[1] ?? "");
  const api = query.get("api");
  return api !== null && /^[1-9]\d{0,17}$/.test(api) && !query.has("app") ? BigInt(api) : undefined;
}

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
