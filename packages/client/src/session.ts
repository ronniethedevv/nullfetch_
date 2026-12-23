import { privateKeyToAccount } from "viem/accounts";
import type { Address, Hex, PrivateKeyAccount } from "viem";
import { NullFetchClientError } from "./errors.ts";

/**
 * A parsed `NULLFETCH_SESSION` string.
 *
 * The string reaches a process through an environment variable or stdin, never a command-line
 * argument: command lines are world-readable in `/proc` and land in shell history.
 */
export interface ParsedSession {
  sessionId: bigint;
  account: PrivateKeyAccount;
  /** The session key's address, which is what the vault recorded when the session opened. */
  address: Address;
}

/**
 * Parses `<sessionId>:<privateKeyHex>`.
 *
 * Nothing this function throws carries any part of the key, because a parse failure is the most
 * likely moment for a session string to reach a log.
 */
export function parseSessionString(session: string): ParsedSession {
  const trimmed = session.trim();
  const separator = trimmed.indexOf(":");
  if (separator === -1) {
    throw new NullFetchClientError(
      "bad_session_string",
      "A session string is <sessionId>:<privateKeyHex>, and this one has no colon.",
    );
  }

  const idPart = trimmed.slice(0, separator);
  const keyPart = trimmed.slice(separator + 1);

  const sessionId = parseSessionId(idPart);

  if (!/^0x[0-9a-fA-F]{64}$/.test(keyPart)) {
    throw new NullFetchClientError(
      "bad_private_key",
      "The key part of a session string must be 0x followed by 64 hex characters.",
    );
  }

  let account: PrivateKeyAccount;
  try {
    account = privateKeyToAccount(keyPart as Hex);
  } catch {
    // Not expected after the shape check, and still never re-raised with the original message,
    // which would carry the key.
    throw new NullFetchClientError("bad_private_key", "The key part of a session string is not a valid private key.");
  }

  return { sessionId, account, address: account.address };
}

/** Parses a decimal session id. Ids come from `++sessionCount`, so zero is never one of them. */
export function parseSessionId(value: string): bigint {
  if (!/^[0-9]+$/.test(value)) {
    throw new NullFetchClientError("bad_session_id", "A session id must be decimal digits.");
  }
  const sessionId = BigInt(value);
  if (sessionId === 0n) {
    throw new NullFetchClientError("bad_session_id", "Session ids start at 1, so 0 is not a session.");
  }
  if (sessionId > 2n ** 256n - 1n) {
    throw new NullFetchClientError("bad_session_id", "That session id does not fit in uint256.");
  }
  return sessionId;
}

/**
 * The session string from stdin, when it was piped in.
 *
 * Reads only when stdin is not a terminal, so an interactive run is never left hanging on a read
 * that will not finish. The value is returned, not logged, and is the caller's to hold.
 */
export async function readSessionFromStdin(
  stdin: AsyncIterable<unknown> & { isTTY?: boolean },
): Promise<string | undefined> {
  if (stdin.isTTY === true) return undefined;
  let text = "";
  for await (const chunk of stdin) {
    text += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk as Uint8Array);
    if (text.length > 4_096) break;
  }
  const value = text.trim();
  return value.length === 0 ? undefined : value;
}
