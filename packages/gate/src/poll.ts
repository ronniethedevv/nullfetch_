import type { Gate } from "./gate.ts";

/** Between event polls. A revoke takes effect within one of these, as long as the chain can be read. */
export const DEFAULT_POLL_INTERVAL_MS = 3_000;

export interface PollOptions {
  intervalMs?: number;
  /** Called when a poll throws, with what it was doing. The loop keeps running: an RPC blip is not a reason to stop. */
  onError?: (error: unknown, doing: "session refresh" | "saving the state file") => void;
  /** Also write the whole state file after each poll. */
  persist?: boolean;
  /** Called when the gate stops taking calls because it cannot see the chain, and when it takes them again. */
  onTakingCalls?: (taking: boolean) => void;
}

/**
 * Polls the chain for new events until the returned function is called.
 *
 * Polls never overlap: the next one is scheduled after the last finishes, so a slow RPC endpoint
 * cannot pile up requests behind itself. A failed poll is logged and the loop continues, because
 * the alternative is a gate that stops noticing revocations after one timeout. The gate itself stops
 * taking calls when they have failed for too long.
 */
export function startPolling(gate: Gate, options: PollOptions = {}): () => void {
  const intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  let stopped = false;
  let wasTaking = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tick = async (): Promise<void> => {
    try {
      await gate.refresh();
    } catch (error) {
      options.onError?.(error, "session refresh");
    }
    // An endpoint that is stuck on an old block answers every poll, so nothing above says so.
    const { takingCalls } = gate.chain();
    if (takingCalls !== wasTaking) options.onTakingCalls?.(takingCalls);
    wasTaking = takingCalls;
    // Its own try, because the two fail for different reasons and only one of them is the chain's.
    // Sharing one meant an RPC outage stopped the state file being written for the whole outage.
    try {
      if (options.persist === true) await gate.persist();
    } catch (error) {
      options.onError?.(error, "saving the state file");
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
