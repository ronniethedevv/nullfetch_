import type { Address } from "viem";
import { isLoopbackHost } from "./canonical.ts";

/** Where a gate says, free, what it sells and which listing it serves. */
export const INFO_PATH = "/nf/info";

/** A real answer is a few kilobytes. This is enough for a long price list and too little to choke on. */
const INFO_BYTES = 64 * 1024;
const INFO_TIMEOUT_MS = 8_000;
const MOST_ROUTES = 100;
const MOST_TEXT = 300;

/** One listing on one deployment. The number alone is not enough: every vault has a listing 1. */
export interface ListingId {
  chainId: number;
  vault: Address;
  apiId: bigint;
}

/** What a site says about itself at `/nf/info`. Only `listing` settles anything. The rest is its own words. */
export interface SiteInfo {
  listing: ListingId;
  routes: { method: string; path: string; units: number }[];
  docs?: string;
}

/**
 * Where a listing can be called by someone other than its seller, if anywhere.
 *
 * Whoever registers a listing writes its address, and this is asked for it from inside other people's
 * networks. An address that means something only there, such as a router's page, is never what a real
 * seller would register.
 */
export function publicOrigin(endpoint: string): string | undefined {
  if (!URL.canParse(endpoint)) return undefined;
  const { protocol, hostname, origin } = new URL(endpoint);
  if (protocol !== "https:") return undefined;
  const host = hostname.replace(/\.$/, "");
  // `URL` has already turned every way of writing an IPv4 address into four plain numbers.
  if (isLoopbackHost(host) || host.startsWith("[") || /^[\d.]+$/.test(host)) return undefined;
  if (!host.includes(".") || /\.(local|internal|intranet|lan|home|corp|arpa)$/.test(host)) return undefined;
  return origin;
}

/**
 * Asks a site which listing is its own.
 *
 * Anyone can register a listing under another seller's name and address, take payment for the calls that
 * then fail, and be stopped by nothing on chain. What they cannot do is change what the seller's own site
 * answers. So a listing is a seller's own when the listing names the site and the site names the listing.
 *
 * `undefined` when there is no usable answer, which proves nothing either way.
 */
export async function askSite(
  origin: string,
  {
    fetch = globalThis.fetch,
    timeoutMs = INFO_TIMEOUT_MS,
  }: { fetch?: typeof globalThis.fetch; timeoutMs?: number } = {},
): Promise<SiteInfo | undefined> {
  try {
    const answer = await fetch(`${origin}${INFO_PATH}`, {
      headers: { accept: "application/json" },
      // A site that sends the question elsewhere has not answered it, and "elsewhere" could be anywhere.
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (answer.ok) return readSiteInfo(JSON.parse(await textUpTo(answer, INFO_BYTES)));
    await answer.body?.cancel();
  } catch {
    // No connection, a bad certificate, too slow, too long or not JSON.
  }
  return undefined;
}

export function readSiteInfo(value: unknown): SiteInfo | undefined {
  if (!isRecord(value) || !isRecord(value.listing)) return undefined;
  const { chainId, vault, apiId } = value.listing;
  if (typeof chainId !== "number" || typeof vault !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(vault)) return undefined;
  if (typeof apiId !== "string" || !/^[1-9]\d{0,77}$/.test(apiId)) return undefined;

  const routes: SiteInfo["routes"] = [];
  for (const route of Array.isArray(value.routes) ? value.routes.slice(0, MOST_ROUTES) : []) {
    if (!isRecord(route)) continue;
    const { method, path, units } = route;
    if (typeof method !== "string" || !/^[A-Za-z]{1,10}$/.test(method)) continue;
    if (typeof path !== "string" || !path.startsWith("/") || path.length > MOST_TEXT || /\p{C}/u.test(path)) continue;
    if (typeof units !== "number" || !Number.isSafeInteger(units) || units < 1) continue;
    routes.push({ method, path, units });
  }

  const info: SiteInfo = { listing: { chainId, vault: vault as Address, apiId: BigInt(apiId) }, routes };
  if (typeof value.docs === "string" && value.docs.length <= MOST_TEXT && URL.canParse(value.docs)) {
    const docs = new URL(value.docs);
    if (docs.protocol === "https:") info.docs = docs.href;
  }
  return info;
}

/**
 * Where the web app answers for every site at once.
 *
 * Asking each site oneself shows one's own network address to all of them, and anyone can add one to the
 * list. So whoever wants the whole list asks here, and only the web app is seen.
 */
export const SITE_REPORT_PATH = "/api/providers";

/** The report as it travels: each site as it describes itself, or with no listing if it did not. */
export interface SiteReportJson {
  sites: {
    origin: string;
    listing: { chainId: number; vault: string; apiId: string } | null;
    routes: SiteInfo["routes"];
    docs: string | null;
  }[];
}

/** By origin. `undefined` for a site that gave no usable answer, and no entry for one that was not asked. */
export type SiteReport = ReadonlyMap<string, SiteInfo | undefined>;

export function readSiteReport(value: unknown): SiteReport {
  const sites = isRecord(value) ? value.sites : undefined;
  if (!Array.isArray(sites)) throw new TypeError("not a site report");
  return new Map(sites.filter(isRecord).map((site) => [String(site.origin), readSiteInfo(site)]));
}

export function isSameListing(left: ListingId, right: ListingId): boolean {
  return (
    left.chainId === right.chainId &&
    left.vault.toLowerCase() === right.vault.toLowerCase() &&
    left.apiId === right.apiId
  );
}

async function textUpTo(answer: Response, limit: number): Promise<string> {
  if (answer.body === null) return "";
  const reader = answer.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw new RangeError("the answer is too long");
    }
    text += decoder.decode(value, { stream: true });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
