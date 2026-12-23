/**
 * The dashboard's Content Security Policy.
 *
 * The agent console had one from the start because it is the page that routes traffic. The
 * dashboard did not, which was the wrong way round for one thing: the console holds no wallet, no
 * FHE SDK and no credentials, and the dashboard holds all three. The Zama SDK keeps its transport
 * key pair and the signed decryption permit in IndexedDB, both same-origin readable, so any script
 * that reaches this origin can lift them and read the buyer's balance, every set-aside, every
 * running total and the seller's revenue until the permit expires. A policy is the main thing
 * between that store and an injected script.
 *
 * `frame-ancestors 'none'` matters separately: without it a wallet-connected dashboard with
 * "Withdraw everything" and "Revoke" on it can be framed.
 *
 * Only five hosts are needed, and each is here for a reason that can be checked:
 *
 * - the RPC endpoint the app reads from, which is `VITE_RPC_URL` or the public BNB testnet node;
 * - `relayer.testnet.zama.org`, the relayer that checks encrypted inputs and answers decryption
 *   requests;
 * - the bucket Zama publishes its encryption key in. The relayer hands out the address, at
 *   `/v2/keyurl`, so it is in no package. Without it numbers can be read and nothing can be
 *   encrypted: a deposit or an approval stops at "Encryption failed". It is the one bucket and not
 *   `*.amazonaws.com`, where anyone can rent a place to send a buyer's key to. The live test,
 *   `npm run smoke:testnet`, fails if Zama moves it;
 * - `ethereum-sepolia-rpc.publicnode.com`, which the SDK's `bscTestnet` record names for key
 *   verification, so decryption fails without it;
 * - `bsc-testnet.bnbchain.org`, that record's own network endpoint, kept because the app overrides
 *   `network` but the SDK may still reach it.
 *
 * `wasm-unsafe-eval` is needed: the FHE encryption runs as WebAssembly. `img-src data:` is for
 * inline icons. There is no `connect-src wss:` here, unlike the console: the dashboard opens no
 * websocket, so it does not get the scheme-wide hole the console cannot avoid.
 *
 * It has to be a response header. A server-set `default-src` or `script-src` overrides a `<meta>`
 * tag, and a `<meta>` tag cannot carry `frame-ancestors` at all.
 */

/**
 * The public endpoint used when `VITE_RPC_URL` is not set.
 *
 * It lives here rather than in `rpc.ts` because the Vite config imports this module to build the
 * policy, and `rpc.ts` reads `import.meta.env`, which does not exist when Node loads the config.
 */
export const DEFAULT_RPC_URL = "https://bsc-testnet-rpc.publicnode.com";

/** The hosts the SDK names for this chain, beyond whichever RPC endpoint the app is pointed at. */
export const SDK_HOSTS = [
  "https://relayer.testnet.zama.org",
  "https://zama-mpc-testnet-public-efd88e2b.s3.eu-west-1.amazonaws.com",
  "https://ethereum-sepolia-rpc.publicnode.com",
  "https://bsc-testnet.bnbchain.org",
] as const;

export interface DashboardCspOptions {
  /** The RPC endpoint the app reads from. */
  rpcUrl: string;
  /** Relaxations the dev server needs and production must not have. */
  dev?: boolean;
}

export function dashboardCsp({ rpcUrl, dev = false }: DashboardCspOptions): string {
  const origin = (url: string): string => {
    try {
      return new URL(url).origin;
    } catch {
      return "";
    }
  };
  const connect = ["'self'", origin(rpcUrl), ...SDK_HOSTS].filter((entry) => entry !== "");
  // Vite's dev server needs an inline script for the React refresh runtime and a websocket for
  // hot reload. Production gets neither.
  const script = dev ? "'self' 'wasm-unsafe-eval' 'unsafe-inline'" : "'self' 'wasm-unsafe-eval'";
  if (dev) connect.push("ws:", "http://localhost:*", "https://localhost:*");

  return [
    "default-src 'none'",
    `script-src ${script}`,
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${[...new Set(connect)].join(" ")}`,
    "form-action 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join("; ");
}
