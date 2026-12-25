import { INFO_PATH } from "./listing.ts";
import { RECEIPT_PATH } from "./receipt.ts";
import { CHARGED_HEADER } from "./sign.ts";

/** The pages a gate serves by itself, to anyone. No API can sell a route at these. */
const FREE_PAGES: ReadonlySet<string> = new Set([INFO_PATH, "/nf/healthz", "/nf/whoami"]);

/** @param path  Without the query. */
export function isFreePage(path: string): boolean {
  return FREE_PAGES.has(path) || path.startsWith(RECEIPT_PATH);
}

/**
 * What a seller says a call cost, as a multiple of the session's price: 0 when it was free, and undefined when the
 * answer does not say.
 *
 * The gate puts it on every answer it passes on from the API. Its own pages have none, and neither do its refusals,
 * which `isGateErrorCode` tells. Any other answer without one came from something in between, or from a seller that
 * leaves out what it should say, and may have been charged.
 *
 * @param path  The path that was asked for, without the query.
 */
export function unitsCharged(answer: Response, path: string): number | undefined {
  const charged = answer.headers.get(CHARGED_HEADER);
  if (charged !== null) return /^\d{1,9}$/.test(charged) ? Number(charged) : undefined;
  return isFreePage(path) ? 0 : undefined;
}
