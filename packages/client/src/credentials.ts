/**
 * Headers that carry a key for some service.
 *
 * Every service has its own name for that header, so this goes by the words in it and would rather
 * stop one too many.
 */
const CREDENTIAL =
  /key(-|$)|token|secret|cookie|passw|credential|bearer|jwt|(^|-)auth(?!or(s|ed)?(-|$))|^openai-(organization|project)$/;

/** Marks one request, so that sending it twice does it once. Dropping it would undo that. */
const NOT_A_CREDENTIAL = /(^|-)idempotency-key$/;

/**
 * Whether a header looks like the caller's own key for something.
 *
 * A seller is paid through the session and needs no other key, so one of these on a request is a key
 * meant for somebody else.
 */
export function isCredentialHeader(name: string): boolean {
  const folded = name.toLowerCase().replace(/[^a-z0-9]/g, "-");
  return CREDENTIAL.test(folded) && !NOT_A_CREDENTIAL.test(folded);
}
