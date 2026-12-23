import { concat, keccak256, toBytes } from "viem";
import type { Address } from "viem";

/** Digits and capitals without I, L, O and U, which are misread or spell things. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * An address as a code a person can compare on two screens, such as `K7QF-2MXP-9RTA`.
 *
 * An agent shows it beside the link it asks its owner to open, and the page works it out again from
 * the address in the link. A link sent by someone else carries another address, and so another code.
 *
 * Twelve characters are 60 bits. Eight would be quicker to read, but a stranger with a graphics card
 * could make a key with a matching code in minutes, once the agent's address is on chain.
 */
export function pairingCode(address: Address): string {
  let bits = BigInt(keccak256(concat([toBytes("NullFetch pairing code"), toBytes(address)]))) >> 196n;
  let code = "";
  for (let index = 0; index < 12; index += 1) {
    code = `${ALPHABET[Number(bits & 31n)]}${code}`;
    bits >>= 5n;
  }
  return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
}
