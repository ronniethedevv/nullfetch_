import { cheapest, isSameListing, publicOrigin, whatIsMissing } from "@nullfetch/client";
import type { CallExample, SiteAnswer, SiteReport } from "@nullfetch/client";
import type { Address } from "viem";
import { formatAmount } from "./format.ts";
import { TOKEN_DECIMALS } from "./token.ts";
import { inOfferOrder } from "./vault.ts";
import type { Api } from "./vault.ts";

/**
 * Whether a listing belongs to the site it names.
 *
 * `confirmed`   the site says this listing is its own.
 * `other`       the site says another one is. This is a copy or out of date, and works for nobody either way.
 * `unanswered`  the site did not say.
 * `private`     only the seller's own machine or network can reach the address, so nobody can ask.
 * `checking`    the answer has not arrived.
 * `unknown`     the check failed, or it ran before this listing was registered.
 */
export type SiteCheck = "confirmed" | "other" | "unanswered" | "private" | "checking" | "unknown";

export interface Provider extends Api {
  apiId: bigint;
  /** The web address without its `https://`, spelled the way it is really spelled. */
  site: string;
  check: SiteCheck;
  /** For `other`: the listing the site says is its own, if that is on this vault. */
  names?: bigint;
  /** What the site says about itself, once it has confirmed the listing. For any other these are not its words. */
  said?: SiteAnswer;
}

/**
 * Puts what the chain says about each listing next to what its site says.
 *
 * The comparison is made here, from listings this page read itself. The server only passes on what each
 * site answered.
 */
export function checkProviders(
  apis: readonly (Api & { apiId: bigint })[],
  deployment: { chainId: number; vault: Address },
  report: SiteReport | "checking" | undefined,
): Provider[] {
  return apis.map((listing) => {
    const api = { ...listing, name: printable(listing.name) };
    const origin = publicOrigin(api.endpoint);
    if (origin === undefined) return { ...api, site: printable(api.endpoint), check: "private" };

    const provider: Provider = { ...api, site: new URL(origin).host, check: "unknown" };
    if (report === "checking") return { ...provider, check: "checking" };
    if (report === undefined || !report.has(origin)) return provider;

    const said = report.get(origin);
    if (said === undefined) return { ...provider, check: "unanswered" };
    if (isSameListing(said.listing, { ...deployment, apiId: api.apiId }))
      return { ...provider, check: "confirmed", said };
    const here = isSameListing(said.listing, { ...deployment, apiId: said.listing.apiId });
    return { ...provider, check: "other", ...(here ? { names: said.listing.apiId } : {}) };
  });
}

/**
 * Whether the buyer can put money behind a listing, given the unconfirmed one they said they know.
 *
 * One that its own site disowns is refused whatever they say. No call on it could ever work, so nobody who
 * understood what it is would want it.
 */
export function canApprove({ active, apiId, check }: Provider, known: bigint | undefined): boolean {
  return active && (check === "confirmed" || (needsWord(check) && known === apiId));
}

/** Whether the buyer has to say they know whose listing it is, because no site has. */
export function needsWord(check: SiteCheck): boolean {
  return check === "unanswered" || check === "private" || check === "unknown";
}

/** What a call costs, in the same words wherever a buyer compares providers or approves an app for one. */
export function priceText({ pricePerCall, said }: Pick<Provider, "pricePerCall" | "said">): string {
  const { price, varies } = cheapest(pricePerCall, said);
  return `${varies ? "From " : ""}${formatAmount(price, TOKEN_DECIMALS)} cUSDC a call`;
}

/** Without the characters that are not seen but change how the rest is read, such as one that reverses it. */
function printable(text: string): string {
  return text.replace(/\p{C}/gu, "");
}

/** What a page says about each answer. The web address is the one thing here that nobody can copy. */
export function describeCheck({ check, site, names }: Pick<Provider, "check" | "site" | "names">): {
  tone: "ok" | "warn" | "err";
  label: string;
  text: string;
} {
  switch (check) {
    case "confirmed":
      return {
        tone: "ok",
        label: "Confirmed by this site",
        text: "This site says the listing is its own. Check the address letter by letter: a lookalike can confirm its own listing too.",
      };
    case "other":
      return {
        tone: "err",
        label: "Not this site's listing",
        text: `${site} says its listing is ${names === undefined ? "on another contract" : `#${names}`}, not this one. This is a copy, or out of date. The site would refuse every call, and whoever registered this could still take the limit you set.`,
      };
    case "unanswered":
      return {
        tone: "warn",
        label: "Not confirmed",
        text: `${site} does not say this listing is its own. It may be offline, or someone may have copied its name and address to take the limit you set.`,
      };
    case "private":
      return {
        tone: "warn",
        label: "Not confirmed",
        text: "Only the seller's own machine or network can reach this address, so nothing can check it, and an app anywhere else cannot call it.",
      };
    case "checking":
      return { tone: "warn", label: "Checking", text: "Asking this site whether the listing is its own." };
    case "unknown":
      return {
        tone: "warn",
        label: "Not checked",
        text: "The check has not reached this listing. Until it does, nothing says whether it belongs to the address it names. Reload the page in a minute.",
      };
  }
}

/**
 * The main list, and what stays behind a button.
 *
 * `listed` are confirmed and say what they sell, with an example call. `undescribed` are confirmed and do not yet.
 * Both go by address, which nobody can pay to change. `rest` is what no site has confirmed, newest first.
 */
export function splitProviders(providers: readonly Provider[]): Record<"listed" | "undescribed" | "rest", Provider[]> {
  const confirmed = providers
    .filter(({ check }) => check === "confirmed")
    .sort((a, b) => a.site.localeCompare(b.site, "en") || Number(b.apiId - a.apiId));
  return {
    listed: confirmed.filter((provider) => missingFrom(provider) === undefined),
    undescribed: confirmed.filter((provider) => missingFrom(provider) !== undefined),
    rest: inOfferOrder(providers.filter(({ check }) => check !== "confirmed")),
  };
}

/** What a confirmed listing still has to say to be on the main list. For any other, nothing it says counts yet. */
export function missingFrom({ said }: Pick<Provider, "said">): string | undefined {
  return said === undefined ? undefined : whatIsMissing(said);
}

/** Every word typed has to be somewhere in the listing. */
export function matchesSearch({ site, name, owner, apiId, said }: Provider, search: string): boolean {
  const routes = said?.routes.map(({ method, path }) => `${method} ${path}`) ?? [];
  const text = [site, name, owner, `#${apiId}`, said?.description, ...routes].join("\n").toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

const MOST_SITE = 34;

/**
 * A listing on one line, for a menu.
 *
 * A menu cuts a long line off at the end, and the end of a web address is the part that says whose it
 * is. So a long one loses its beginning here instead.
 */
export function optionLabel({ apiId, site, name }: Pick<Provider, "apiId" | "site" | "name">): string {
  const address = site.length > MOST_SITE ? `…${site.slice(-MOST_SITE)}` : site;
  return `${address}, ${name} (#${apiId})`;
}

/** The link a provider can put on their own site. */
export function providerLink(apiId: bigint, base: string): string {
  return `${base}/#/providers?api=${apiId}`;
}

/** An example's request the way it is sent: the first line, the headers, a gap and the body. */
export function requestText({ method, path, headers = {}, body }: Omit<CallExample, "description" | "units">): string {
  const head = [`${method} ${path}`, ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`)];
  return [head.join("\n"), ...(body === undefined ? [] : [body])].join("\n\n");
}
