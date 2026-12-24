/**
 * Whether a promise is still waiting after `ms`.
 *
 * It never rejects. A promise that failed is no longer waiting, and why is for whoever awaits it to find out.
 */
export async function stillPending(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), ms);
  });
  const finished = promise.then(
    () => false,
    () => false,
  );
  try {
    return await Promise.race([finished, waited]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How long Zama's relayer asked to be left alone, in milliseconds, or null when it did not say.
 *
 * The SDK's errors carry it as `retryAfter`, in seconds. Waiting what it asks for beats a pause of our own, which
 * would either hammer it or sit idle through the grace window.
 */
export function retryAfterMs(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const seconds = (error as { retryAfter?: unknown }).retryAfter;
  if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1_000);
  return null;
}
