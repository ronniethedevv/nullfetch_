import type { Gate } from "./gate.ts";

/** Seconds between event polls. Revocation takes effect within one of these. */
export const DEFAULT_POLL_INTERVAL_MS = 3_000;

export interface PollOptions {
  intervalMs?: number;
  /** Called when a poll throws. The loop keeps running: an RPC blip is not a reason to stop. */
  onError?: (error: unknown) => void;
  /** Also write the restart state after each poll. */
  persist?: boolean;
}

/**
 * Polls the chain for new events until the returned function is called.
 *
 * Polls never overlap: the next one is scheduled after the last finishes, so a slow RPC endpoint
 * cannot pile up requests behind itself. A failed poll is logged and the loop continues, because
 * the alternative is a gate that stops noticing revocations after one timeout.
 */
export function startPolling(gate: Gate, options: PollOptions = {}): () => void {
  const intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tick = async (): Promise<void> => {
    try {
      await gate.refresh();
      if (options.persist === true) await gate.persist();
    } catch (error) {
      options.onError?.(error);
    }
    if (stopped) return;
    timer = setTimeout(() => void tick(), intervalMs);
    // Node keeps the process alive for a pending timer; a gate's own loop should not be what
    // holds a CLI open.
    timer.unref?.();
  };

  timer = setTimeout(() => void tick(), intervalMs);
  timer.unref?.();

  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}
