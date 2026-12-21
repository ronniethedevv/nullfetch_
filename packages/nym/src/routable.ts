import { NymError } from "./errors.ts";

/**
 * Whether a URL may be routed through the mixnet.
 *
 * HTTPS on port 443 only. Nym's exit policy accepts 443 for general hosts, so another port is
 * likely to be dropped at the exit and look like a hung request; plain HTTP would be readable at
 * the exit, which gives away in cleartext what the tunnel was for.
 */
export function isRoutable(url: string | URL): boolean {
  let parsed: URL;
  try {
    parsed = typeof url === "string" ? new URL(url) : url;
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  return parsed.port === "" || parsed.port === "443";
}

/** `isRoutable`, as a refusal. Carries host and port, never the path or the query. */
export function assertRoutable(url: string | URL): URL {
  const parsed = typeof url === "string" ? safeParse(url) : url;
  if (parsed === undefined) {
    throw new NymError("not_routable", "A routed request needs an absolute URL.");
  }
  if (!isRoutable(parsed)) {
    throw new NymError(
      "not_routable",
      "Routed destinations must be HTTPS on port 443: Nym's exit policy accepts 443, and plain HTTP would be readable at the exit.",
      destinationOf(parsed),
    );
  }
  return parsed;
}

/** `host:port`, which is all the exit learns and all a report may carry. */
export function destinationOf(url: string | URL): string {
  const parsed = typeof url === "string" ? safeParse(url) : url;
  if (parsed === undefined) return "unknown";
  const port = parsed.port === "" ? (parsed.protocol === "http:" ? "80" : "443") : parsed.port;
  return `${parsed.hostname}:${port}`;
}

function safeParse(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}
