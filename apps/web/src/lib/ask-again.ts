/**
 * The wallet in the page, asked for its account again when it says it never gave it.
 *
 * MetaMask gives a site its account on the networks MetaMask knows at that moment. A network this site then asks it
 * to add comes without the account: the page still reads as connected, and every transaction and signature is refused
 * with code 4100 before anything is shown. That is everyone who is new to BSC testnet (seen with MetaMask 13.61.1 in
 * December 2026). Asking for the account again puts it right, at the cost of one more yes in the wallet, and a wallet
 * that has nothing missing is never asked.
 */

export interface Wallet {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
}

const UNAUTHORIZED = 4100;

/** What needs the account to have been given. Anything else that is refused is refused for a reason of its own. */
const USES_THE_ACCOUNT = new Set(["eth_sendTransaction", "eth_signTypedData_v4", "personal_sign"]);

/** One wrapper for each wallet, because the page compares wallets by identity. */
const wrapped = new WeakMap<Wallet, Wallet>();

export function askAgain<T extends Wallet>(wallet: T): T {
  const known = wrapped.get(wallet);
  if (known !== undefined) return known as T;

  const request: Wallet["request"] = async (args) => {
    try {
      return await wallet.request(args);
    } catch (error) {
      if (codeOf(error) !== UNAUTHORIZED || !USES_THE_ACCOUNT.has(args.method)) throw error;
      await wallet.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
      return wallet.request(args);
    }
  };

  // Over an empty object rather than over the wallet: some wallets freeze theirs, and a proxy may not answer
  // differently for a frozen one. Functions keep the wallet as their `this`, which its listeners need.
  const asked = new Proxy({} as T, {
    get: (_, key) => {
      if (key === "request") return request;
      const value: unknown = Reflect.get(wallet, key, wallet);
      return typeof value === "function" ? value.bind(wallet) : value;
    },
    has: (_, key) => key in wallet,
    set: (_, key, value) => Reflect.set(wallet, key, value, wallet),
  });
  wrapped.set(wallet, asked);
  return asked;
}

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}
