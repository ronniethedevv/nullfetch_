import { useEffect, useSyncExternalStore } from "react";
import { routingStore } from "../config/routing.ts";
import type { RoutingSnapshot } from "../lib/routing.ts";

// Module level, so their identity is stable and `useSyncExternalStore` does not resubscribe on
// every render.
const subscribe = (listener: () => void): (() => void) => routingStore.subscribe(listener);
const getSnapshot = (): RoutingSnapshot => routingStore.snapshot();

/** How often the guard's refusal list is re-read. It has no way to announce one. */
const REFUSAL_POLL_MS = 2000;

/**
 * The routing state, for any screen that shows it.
 *
 * The poll exists because the leak guard records a refused direct request and does not tell
 * anyone. Without it a bypass attempt would sit in the guard unseen until the next unrelated
 * render, and the whole point of showing refusals is that they are seen.
 */
export function useRouting(): RoutingSnapshot {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);

  useEffect(() => {
    if (snapshot.state === "off") return;
    const timer = setInterval(() => routingStore.refresh(), REFUSAL_POLL_MS);
    return () => clearInterval(timer);
  }, [snapshot.state]);

  return snapshot;
}
