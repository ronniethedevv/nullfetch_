/**
 * Does `NF_PUBLIC_ORIGIN` agree with the listing this process serves?
 *
 * The gate verifies every request against `NF_PUBLIC_ORIGIN`, and a buyer signs the origin derived
 * from the listing's registered endpoint. The two have to be the same string. When they are not,
 * nothing fails at startup and nothing looks wrong: the seller comes up, the health check passes,
 * and every paid request is rejected with a 401 whose log line says only that the signature did not
 * verify. That is a bad way to find out, and a worse one if a judge finds out first.
 *
 * It is worth being strict about because a listing's endpoint cannot be changed. `registerApi`
 * writes it and `updateApi` touches only the settler, the price and the active flag, so a seller
 * moving to a new address needs a new listing, not an edit. A check at boot is the difference
 * between noticing that during a deploy and noticing it during judging.
 *
 * The origin is derived the same way the seller dashboard derives it for its setup card, with
 * `URL.origin`: scheme, host and non-default port, no path, no trailing slash.
 */
export interface ListingOriginProblem {
  /** What is wrong, as a sentence for a startup error. */
  reason: string;
  /** The origin the listing implies, when one could be derived. */
  expected?: string;
}

/**
 * Returns a problem when the configured origin cannot be the one buyers will sign, or undefined
 * when the two agree.
 *
 * @param endpoint      The listing's registered endpoint, as free text from the chain.
 * @param publicOrigin  The configured `NF_PUBLIC_ORIGIN`.
 */
export function listingOriginProblem(endpoint: string, publicOrigin: string): ListingOriginProblem | undefined {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return {
      reason: `its registered endpoint ${JSON.stringify(endpoint)} is not a URL, so no buyer can derive an origin to sign`,
    };
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return {
      reason: `its registered endpoint ${JSON.stringify(endpoint)} is neither http nor https`,
    };
  }

  if (url.origin !== publicOrigin) {
    return {
      reason: `its registered endpoint is ${JSON.stringify(endpoint)}, so buyers sign ${url.origin}, but NF_PUBLIC_ORIGIN is ${publicOrigin}`,
      expected: url.origin,
    };
  }

  return undefined;
}

/** The startup error, with both values and what to do about it, since neither is guessable. */
export function listingOriginError(apiId: bigint, problem: ListingOriginProblem): string {
  const fix =
    problem.expected === undefined
      ? "Register a listing whose endpoint is an http or https URL, and point NF_API_ID at it."
      : `Either set NF_PUBLIC_ORIGIN to ${problem.expected}, or register a new listing whose endpoint is the origin you mean to serve on and point NF_API_ID at that. A listing's endpoint cannot be changed after registration.`;
  return `This seller is configured to serve API ${apiId}, but ${problem.reason}. Every signed request would be rejected with a 401. ${fix}`;
}
