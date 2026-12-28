import type { Address } from "viem";
import { isLoopbackHost } from "./canonical.ts";

/** Where a gate says, free, what it sells and which listing it serves. */
export const INFO_PATH = "/nf/info";

/** A real answer is a few kilobytes. This is enough for a long price list and too little to choke on. */
export const INFO_BYTES = 64 * 1024;
const INFO_TIMEOUT_MS = 8_000;
const MOST_ROUTES = 100;
const MOST_TEXT = 300;

/** How much a seller can say. The gate holds them to it at the start, and a reader stops there whoever wrote it. */
export const MOST_WORDS = 500;
export const MOST_EXAMPLES = 50;
export const MOST_SAMPLE = 4_000;
const MOST_HEADERS = 10;

/** One listing on one deployment. The number alone is not enough: every vault has a listing 1. */
export interface ListingId {
  chainId: number;
  vault: Address;
  apiId: bigint;
}

/** One call the seller has written up: what it does, what to send and what comes back. */
export interface CallExample {
  description: string;
  method: string;
  /** As it would be called, query and all. */
  path: string;
  /** What it costs, as a multiple of the listing's price. */
  units: number;
  headers?: Record<string, string>;
  /** Both as text to read, laid out when it was JSON. */
  body?: string;
  answer?: string;
}

/** What a site says about itself at `/nf/info`. Only `listing` settles anything. The rest is its own words. */
export interface SiteInfo {
  listing: ListingId;
  routes: { method: string; path: string; units: number }[];
  examples: CallExample[];
  description?: string;
  limits?: string;
  docs?: string;
  notCharged?: (typeof NOT_CHARGED)[number];
  maxBodyBytes?: number;
  /** False while its gate cannot read the chain. */
  takingCalls?: boolean;
  apiLearnsWhoIsCalling?: boolean;
  takesX402?: boolean;
  signsReceipts?: boolean;
}

/** The two rules a gate can have for errors, in its own words. */
const NOT_CHARGED = ["4xx and 5xx", "401 and 5xx"] as const;
const YES_OR_NO = ["takingCalls", "apiLearnsWhoIsCalling", "takesX402", "signsReceipts"] as const;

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

  const info: SiteInfo = {
    listing: { chainId, vault: vault as Address, apiId: BigInt(apiId) },
    routes: list(value.routes, MOST_ROUTES).flatMap((route) => {
      const call = readCall(route, MOST_TEXT);
      return call === undefined ? [] : [call];
    }),
    examples: list(value.examples, MOST_EXAMPLES).flatMap((example) => {
      const call = readCall(example, MOST_WORDS);
      const description = words(example.description);
      if (call === undefined || description === undefined) return [];
      const [body, answer] = [sample(example.body), sample(example.answer)];
      const headers = readHeaders(example.headers);
      return [
        {
          description,
          ...call,
          ...(headers === undefined ? {} : { headers }),
          ...(body === undefined ? {} : { body }),
          ...(answer === undefined ? {} : { answer }),
        },
      ];
    }),
  };

  const [description, limits] = [words(value.description), words(value.limits)];
  if (description !== undefined) info.description = description;
  if (limits !== undefined) info.limits = limits;
  if (typeof value.docs === "string" && value.docs.length <= MOST_TEXT && URL.canParse(value.docs)) {
    const docs = new URL(value.docs);
    if (docs.protocol === "https:") info.docs = docs.href;
  }
  const notCharged = NOT_CHARGED.find((rule) => rule === value.notCharged);
  if (notCharged !== undefined) info.notCharged = notCharged;
  if (isCount(value.maxBodyBytes)) info.maxBodyBytes = value.maxBodyBytes;
  for (const name of YES_OR_NO) {
    const said = value[name];
    if (typeof said === "boolean") info[name] = said;
  }
  return info;
}

function readCall(
  { method, path, units }: Record<string, unknown>,
  most: number,
): SiteInfo["routes"][number] | undefined {
  if (typeof method !== "string" || !/^[A-Za-z]{1,10}$/.test(method)) return undefined;
  if (typeof path !== "string" || !path.startsWith("/") || path.length > most || /\p{C}/u.test(path)) return undefined;
  return isCount(units) ? { method, path, units } : undefined;
}

function readHeaders(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const headers = Object.entries(value)
    .filter((entry): entry is [string, string] => /^[\w-]{1,60}$/.test(entry[0]) && words(entry[1]) !== undefined)
    .slice(0, MOST_HEADERS)
    .map(([name, text]) => [name, words(text)] as const);
  return headers.length === 0 ? undefined : (Object.fromEntries(headers) as Record<string, string>);
}

/** A seller's words on one line, without the characters that hide or reorder what is read. */
function words(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").replace(/\p{C}/gu, "").trim();
  return text === "" ? undefined : upTo(MOST_WORDS, text);
}

/** What is sent or answered, as text to show. */
function sample(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text === "" ? undefined : upTo(MOST_SAMPLE, text.replace(/[^\P{C}\n\t]/gu, ""));
}

/** Never cut through the middle of a character: half of one makes some programs refuse the whole text. */
function upTo(most: number, text: string): string {
  return text.length <= most ? text : `${text.slice(0, most - 1).replace(/\p{Cs}$/u, "")}…`;
}

/**
 * Where the web app answers for every site at once.
 *
 * Asking each site oneself shows one's own network address to all of them, and anyone can add one to the
 * list. So whoever wants the whole list asks here, and only the web app is seen.
 */
export const SITE_REPORT_PATH = "/api/providers";

/** When the web app asked a site, in milliseconds since 1970, and how long the answer took. */
export interface Asked {
  at: number;
  ms: number;
}

/** The report as it travels: each site as it describes itself, or with no listing if it did not. */
export interface SiteReportJson {
  sites: (Partial<Omit<SiteInfo, "listing">> & {
    origin: string;
    listing: { chainId: number; vault: string; apiId: string } | null;
    asked?: Asked;
    shortened?: boolean;
  })[];
}

export interface SiteAnswer extends SiteInfo {
  asked?: Asked;
  /** True when the report had no room for all the routes or examples that the site gave. */
  shortened?: boolean;
}

/** By origin. `undefined` for a site that gave no usable answer, and no entry for one that was not asked. */
export type SiteReport = ReadonlyMap<string, SiteAnswer | undefined>;

export function readSiteReport(value: unknown): SiteReport {
  const sites = isRecord(value) ? value.sites : undefined;
  if (!Array.isArray(sites)) throw new TypeError("not a site report");
  return new Map(
    sites.filter(isRecord).map((site) => {
      const info = readSiteInfo(site);
      const asked = readAsked(site.asked);
      if (info === undefined) return [String(site.origin), undefined];
      return [
        String(site.origin),
        { ...info, ...(asked === undefined ? {} : { asked }), ...(site.shortened === true ? { shortened: true } : {}) },
      ];
    }),
  );
}

/**
 * What a seller still has to say before the listing is shown first: what it sells, and one call to try.
 *
 * Anyone can check it, so nobody has to approve a listing. It says nothing about whether the words are true.
 */
export function whatIsMissing({ description, examples, shortened }: SiteAnswer): string | undefined {
  const missing = [
    ...(description === undefined ? ["no description"] : []),
    // One that was left out of the report is not missing.
    ...(examples.length === 0 && shortened !== true ? ["no example call"] : []),
  ];
  return missing.length === 0 ? undefined : missing.join(" and ");
}

/** Past this an answer says little about now. The report itself can be eleven minutes old when it arrives. */
const FRESH_MS = 15 * 60_000;

/**
 * Whether a site is answering, in the words that are true of it.
 *
 * What was timed is its gate's free page, asked for by the web app's server, and it was timed at one moment. So the
 * moment is always said, and `live` lapses when it is too long ago.
 */
export function describeAnswer(
  { asked, takingCalls }: Pick<SiteAnswer, "asked" | "takingCalls">,
  now: number,
): { live: boolean; text: string } | undefined {
  if (asked === undefined) return undefined;
  const when = timeAgo(asked.at, now);
  if (takingCalls === false) return { live: false, text: `Not taking calls when asked ${when}` };
  const took = asked.ms < 1_000 ? `${asked.ms} ms` : `${(asked.ms / 1_000).toFixed(1)} s`;
  return { live: now - asked.at < FRESH_MS, text: `Answered in ${took}, ${when}` };
}

/** A clock that runs behind the other one's makes it now, never the future. */
function timeAgo(then: number, now: number): string {
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return "just now";
  const [count, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 1_440
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / 1_440), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

/** Read from a report only. A site's own page has no say in when it was asked or how fast it was. */
function readAsked(value: unknown): Asked | undefined {
  if (!isRecord(value) || !isCount(value.at) || !isCount(value.ms)) return undefined;
  return { at: value.at, ms: value.ms };
}

/**
 * What the cheapest call costs, and whether any other costs more.
 *
 * Only the site knows what its routes cost. While it has not said, any of them could cost more than the listing does.
 */
export function cheapest(
  pricePerCall: bigint,
  info: Pick<SiteInfo, "routes"> | undefined,
): { price: bigint; varies: boolean } {
  const units = info?.routes.map((route) => route.units) ?? [];
  const least = units.length === 0 ? 1 : Math.min(...units);
  return { price: pricePerCall * BigInt(least), varies: units.length === 0 || units.some((each) => each > least) };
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

function list(value: unknown, most: number): Record<string, unknown>[] {
  return Array.isArray(value) ? value.slice(0, most).filter(isRecord) : [];
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
