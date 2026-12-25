import { createPublicClient, http } from "viem";
import type { Address } from "viem";
import { bscTestnet } from "viem/chains";
// By path, not by package name. The host compiles each of these to a `.js` beside it, and the package's
// own entry still says `.ts`, so the name leads nowhere once deployed.
import { askSite, publicOrigin } from "../../../../packages/client/src/listing.ts";
import type { SiteInfo, SiteReportJson } from "../../../../packages/client/src/listing.ts";
import { VAULT_ABI } from "../../../../packages/gate/src/vault-abi.ts";

/**
 * Asks every site that a listing names which listing is its own.
 *
 * This is the one part of the app that runs on a server. A browser could ask instead, but then opening
 * the list would show the buyer's network address to every seller on it, and anyone can become a seller.
 * It always asks all of them, so what is asked says nothing about which one a buyer is looking at.
 *
 * It goes only to names on the public internet, over https, and follows no redirect. A name can still be
 * pointed at a private address, but whatever is there would need a certificate for that name to be heard.
 */

/** Long enough that a busy page does not turn into a stream of requests to every seller. */
const KEEP_MS = 60_000;

/** The same limit the pages have, and the same end: the oldest. */
const MOST_LISTINGS = 2_000n;

/** How many sites are asked, the longest listed first. */
const MOST_SITES = 500;

export interface ProvidersOptions {
  /** The address of every listing on the vault. */
  endpoints: () => Promise<string[]>;
  ask?: (origin: string) => Promise<SiteInfo | undefined>;
  now?: () => number;
}

export function createProvidersHandler(options: ProvidersOptions): () => Promise<Response> {
  const { endpoints, ask = askSite, now = Date.now } = options;
  let kept: { at: number; report: Promise<SiteReportJson> } | undefined;

  async function report(): Promise<SiteReportJson> {
    const origins = new Set((await endpoints()).map(publicOrigin).filter((origin) => origin !== undefined));
    const sites = [...origins].slice(0, MOST_SITES).map(async (origin) => {
      const info = await ask(origin);
      const listing = info === undefined ? null : { ...info.listing, apiId: info.listing.apiId.toString(10) };
      return { origin, listing, routes: info?.routes ?? [], docs: info?.docs ?? null };
    });
    return { sites: await Promise.all(sites) };
  }

  return async () => {
    // Shared by everyone who asks while it runs, and dropped if it fails.
    if (kept === undefined || now() - kept.at >= KEEP_MS) {
      const next = { at: now(), report: report() };
      kept = next;
      next.report.catch(() => {
        if (kept === next) kept = undefined;
      });
    }
    try {
      return Response.json(await kept.report, {
        // The host's cache keeps it too, and answers from the last one while it fetches the next.
        headers: { "cache-control": "public, max-age=0, s-maxage=60, stale-while-revalidate=600" },
      });
    } catch {
      return Response.json(
        { error: "listings_unavailable" },
        { status: 502, headers: { "cache-control": "no-store" } },
      );
    }
  };
}

export function readEndpoints(vault: Address, rpcUrl: string): () => Promise<string[]> {
  const client = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) });
  const contract = { address: vault, abi: VAULT_ABI } as const;
  return async () => {
    const count = await client.readContract({ ...contract, functionName: "apiCount" });
    const last = count > MOST_LISTINGS ? MOST_LISTINGS : count;
    const ids = Array.from({ length: Number(last) }, (_, index) => BigInt(index + 1));
    if (ids.length === 0) return [];
    const listings = await client.multicall({
      contracts: ids.map((id) => ({ ...contract, functionName: "getApi" as const, args: [id] as const })),
      allowFailure: false,
      batchSize: 16_384,
    });
    return listings.map(({ endpoint }) => endpoint);
  };
}
