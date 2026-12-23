import type { Address } from "viem";

/**
 * Checking a listing before the chain does.
 *
 * `registerApi` reverts on an over-long name or endpoint and on a zero settler, and a revert costs
 * the seller gas and tells them nothing. Everything here is the same rule, checked in the form.
 */
export interface ListingDraft {
  name: string;
  endpoint: string;
  price: bigint | undefined;
  settler: string;
}

export type ListingProblem =
  | { field: "name"; message: string }
  | { field: "endpoint"; message: string }
  | { field: "price"; message: string }
  | { field: "settler"; message: string };

/**
 * Byte length, not character length.
 *
 * The contract counts bytes, and one emoji or accented character is several of them, so a name
 * that looks short to a person can still be refused on chain.
 */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function checkListing(draft: ListingDraft, maxTextBytes: number): ListingProblem[] {
  const problems: ListingProblem[] = [];

  if (draft.name.trim().length === 0) {
    problems.push({ field: "name", message: "Give the API a name buyers will recognise." });
  } else if (byteLength(draft.name) > maxTextBytes) {
    problems.push({ field: "name", message: `The name is longer than ${maxTextBytes} bytes.` });
  }

  const endpoint = draft.endpoint.trim();
  if (endpoint.length === 0) {
    problems.push({ field: "endpoint", message: "Buyers need somewhere to send requests." });
  } else if (byteLength(endpoint) > maxTextBytes) {
    problems.push({ field: "endpoint", message: `The endpoint is longer than ${maxTextBytes} bytes.` });
  } else if (!isHttpsOrigin(endpoint)) {
    problems.push({
      field: "endpoint",
      message:
        "Use an https origin, with no path. Plain http is readable at a Nym exit, and the signature covers the origin.",
    });
  }

  if (draft.price === undefined) {
    problems.push({ field: "price", message: "A price is a plain number of cUSDC." });
  } else if (draft.price === 0n) {
    problems.push({ field: "price", message: "A price of zero means no session can ever spend anything." });
  } else if (draft.price > MAX_UINT64) {
    problems.push({ field: "price", message: "That price does not fit in the contract's uint64." });
  }

  if (!/^0x[0-9a-fA-F]{40}$/.test(draft.settler.trim())) {
    problems.push({ field: "settler", message: "A settler address is 0x and 40 hex characters." });
  } else if (/^0x0{40}$/.test(draft.settler.trim())) {
    problems.push({ field: "settler", message: "The zero address cannot settle, so the contract refuses it." });
  }

  return problems;
}

export const MAX_UINT64 = 2n ** 64n - 1n;

/**
 * An endpoint has to be a bare https origin.
 *
 * The signed `origin` field has to match byte for byte, so a trailing path or a query is a listing
 * whose buyers cannot sign a request the gate will accept.
 *
 * Each part is checked rather than comparing the typed string against `url.origin`. That comparison
 * refused two endpoints that are perfectly valid, because `new URL` lowercases the host and drops a
 * redundant `:443`: `https://API.example.com` and `https://api.example.com:443` both parse to an
 * origin that does not equal what was typed. Both sides of the signature run the same URL through
 * `canonicalizeTarget`, so the case a seller types never reaches the signed message.
 */
export function isHttpsOrigin(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:") return false;
    // A path, a query, a fragment or credentials would each make this more than an origin.
    return (
      (url.pathname === "/" || url.pathname === "") &&
      url.search === "" &&
      url.hash === "" &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

export function problemFor(problems: ListingProblem[], field: ListingProblem["field"]): string | undefined {
  return problems.find((problem) => problem.field === field)?.message;
}

/**
 * What a seller has to set to run the gate in front of their own API.
 *
 * Every name is read by `apps/demo-rpc/src/config.ts` and nothing here is invented: a snippet that
 * names a variable the code does not read is worse than no snippet. The two secrets are described
 * rather than shown, and the comment says where they must not go.
 */
export function gateEnv(options: { apiId: bigint; origin: string; upstream: string; rpcUrl: string }): string {
  return [
    `NF_API_ID=${options.apiId.toString(10)}`,
    `NF_PUBLIC_ORIGIN=${options.origin}`,
    `DEMO_UPSTREAM_RPC_URL=${options.upstream}`,
    `BNB_SMART_CHAIN_TESTNET_RPC_URL=${options.rpcUrl}`,
    "",
    "# Secrets. Set them in your host's environment, never in a file you commit",
    "# and never on a command line, which is world-readable in /proc.",
    "SETTLER_PRIVATE_KEY=       # the key that signs settle(), funded with tBNB",
    "TRANSPORT_KEY_DERIVATION_SECRET=   # openssl rand -hex 32, and keep it stable",
  ].join("\n");
}

/**
 * The gate in a server the seller already has, rather than the demo one.
 *
 * `origin` comes from `originForGate`, the same value the settings block uses: two blocks on one
 * card disagreeing about `publicOrigin` is a 401 waiting to happen.
 */
export function gateSnippet(options: { chainId: number; vault: Address; apiId: bigint; origin: string }): string {
  return [
    "import { createGate, createRequestHandler } from '@nullfetch/gate';",
    "",
    "const gate = await createGate({",
    `  chainId: ${options.chainId},`,
    `  vault: '${options.vault}',`,
    `  apiId: ${options.apiId.toString(10)}n,`,
    `  publicOrigin: '${options.origin}',`,
    "  upstreamUrl: 'http://127.0.0.1:3000',",
    "  sessions,            // createChainSessionSource(...)",
    "  statePath: '.nullfetch/gate-state.json',",
    "});",
    "",
    "const handler = createRequestHandler(gate);",
  ].join("\n");
}

/**
 * The origin to put in `NF_PUBLIC_ORIGIN`, derived from a listing's endpoint.
 *
 * The gate compares this against the `origin` field every buyer signs, byte for byte, so it has to
 * be a bare origin: a registered endpoint of `https://api.example.com/rpc` would otherwise be
 * copied straight into the settings and reject every request with a 401. The demo listings on
 * chain 97 are registered as `http://127.0.0.1:8787/rpc`, which is exactly that case, so this is
 * not hypothetical.
 *
 * `warning` is set whenever the listing could not be used as it stands, so the card can say why
 * rather than silently handing over something different from what was registered.
 */
export interface GateOrigin {
  origin: string;
  warning?: string;
}

export function originForGate(endpoint: string): GateOrigin {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return {
      origin: "https://your-api.example",
      warning: "This listing's endpoint is not a URL, so there is nothing to derive an origin from.",
    };
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return {
      origin: "https://your-api.example",
      warning: "This listing's endpoint is not http or https.",
    };
  }

  const hadPath = url.pathname !== "/" || url.search !== "" || url.hash !== "";
  if (url.protocol === "http:") {
    return {
      origin: url.origin,
      warning:
        hadPath === true
          ? "This listing is registered with a path and over plain http. The path is dropped here because the signed origin is bare, and http is readable at a Nym exit. Re-register it as an https origin before buyers rely on it."
          : "This listing is registered over plain http, which is readable at a Nym exit. Re-register it as https before buyers rely on it.",
    };
  }

  return hadPath
    ? {
        origin: url.origin,
        warning:
          "This listing is registered with a path. The path is dropped here, because the origin buyers sign is bare.",
      }
    : { origin: url.origin };
}
