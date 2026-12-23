/** What `fetch` undoes by itself. */
const DECODED: ReadonlySet<string> = new Set(["br", "deflate", "gzip", "x-gzip"]);

/** The first undici that decodes zstd. Node 22 has an older one and Node 24 a newer. */
const ZSTD_SINCE = [7, 12];

/**
 * Whether `fetch` has already decoded this body.
 *
 * It leaves the header in place either way, and what it cannot decode it hands over as it came.
 * Passing decoded bytes on under the header, or encoded ones without it, gives the caller something
 * they cannot read.
 */
export function isDecoded(headers: Headers, undici: string = process.versions.undici ?? "0"): boolean {
  const codings = (headers.get("content-encoding") ?? "")
    .toLowerCase()
    .split(",")
    .map((coding) => coding.trim())
    .filter((coding) => coding !== "");
  if (codings.length === 0) return false;
  const [major = 0, minor = 0] = undici.split(".").map(Number);
  const [sinceMajor = 0, sinceMinor = 0] = ZSTD_SINCE;
  const zstd = major > sinceMajor || (major === sinceMajor && minor >= sinceMinor);
  return codings.every((coding) => DECODED.has(coding) || (zstd && coding === "zstd"));
}
