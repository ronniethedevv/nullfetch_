import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";

/**
 * The session key a buyer hands to one app.
 *
 * Two modes, both from the UI spec. A generated key is made here in the page and shown once; the
 * app never stores it, so a buyer who loses it revokes the session and opens another. "Use my
 * app's address" takes an address the app already controls, and no key is generated or shown at
 * all, which is the mode to prefer when the app has a wallet of its own.
 */
export interface GeneratedKey {
  privateKey: Hex;
  address: Address;
}

export function generateSessionKey(): GeneratedKey {
  const privateKey = generatePrivateKey();
  return { privateKey, address: privateKeyToAccount(privateKey).address };
}

/** `<sessionId>:<privateKeyHex>`, the format `@nullfetch/client` parses. */
export function sessionString(sessionId: bigint, privateKey: Hex): string {
  if (sessionId <= 0n) throw new RangeError("session ids start at 1");
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) throw new TypeError("a session key is 0x and 64 hex characters");
  return `${sessionId.toString(10)}:${privateKey}`;
}

/**
 * The snippet shown beside the session string.
 *
 * Every argument is checked against `createNullFetchClient` in `@nullfetch/client`: it takes the
 * chain id and the vault, because those two are the EIP-712 domain the gate verifies against, and
 * `fetch` takes a whole URL rather than a path. A snippet that does not run is worse than none.
 *
 * The session goes in through an environment variable, never an argument, because a command line
 * is world-readable in `/proc` and lands in shell history. This snippet is the one place the
 * project can make the safe way the obvious way, so the comment stays in it.
 */
export interface SnippetOptions {
  endpoint: string;
  chainId: number;
  vault: Address;
}

export function clientSnippet(options: SnippetOptions): string {
  const url = `${originOf(options.endpoint)}/rpc`;
  return [
    "import { createNullFetchClient } from '@nullfetch/client';",
    "",
    "// Keep the session in the environment. A command line is world-readable in /proc.",
    "const client = createNullFetchClient({",
    "  session: process.env.NULLFETCH_SESSION,",
    `  chainId: ${options.chainId},`,
    `  vault: '${options.vault}',`,
    "});",
    "",
    `const response = await client.fetch('${url}', {`,
    "  method: 'POST',",
    "  headers: { 'content-type': 'application/json' },",
    "  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),",
    "});",
  ].join("\n");
}

/**
 * The bare origin, which is what the request signature carries.
 *
 * A registered endpoint is an attacker-controlled string, so anything that is not plain https
 * becomes a placeholder rather than being pasted into code the buyer is about to run.
 */
export function originOf(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" ? url.origin : "https://your-seller.example";
  } catch {
    return "https://your-seller.example";
  }
}
