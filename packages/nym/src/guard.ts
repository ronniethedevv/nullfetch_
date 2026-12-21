import { NymError } from "./errors.js";
import { destinationOf } from "./routable.js";

/**
 * The browser leak guard.
 *
 * It wraps `fetch` and `XMLHttpRequest` and refuses a direct request to a routed host. That is
 * narrower than it sounds, and the limit has to be said plainly: it cannot see `sendBeacon`,
 * `EventSource`, `WebSocket`, `<img>` or `<script>` sources, or anything inside a cross-origin
 * iframe. Those are the page's Content Security Policy to stop, which is why the agent console
 * sets a tight `default-src` and then `img-src`, `script-src`, `form-action` and `frame-src`
 * rather than `connect-src` alone.
 *
 * The guard fails closed: a request it cannot place is refused, not sent.
 */
export interface LeakGuard {
  /** Hosts that must only be reached through the tunnel. */
  readonly routedHosts: ReadonlySet<string>;
  /** Direct attempts that were refused, for the report. Hosts only. */
  blocked(): string[];
  release(): void;
}

export interface LeakGuardTarget {
  fetch: typeof globalThis.fetch;
  XMLHttpRequest?: typeof XMLHttpRequest;
}

/**
 * Installs the guard on a target, which is `window` in a page and a fake in the tests.
 *
 * The routed fetch must be the one this guard was given, not the global: the guard replaces the
 * global, so a routed call that went through the global would be refused by the guard itself.
 */
export function installLeakGuard(target: LeakGuardTarget, options: { routedHosts: Iterable<string> }): LeakGuard {
  const routedHosts = new Set([...options.routedHosts].map((host) => host.toLowerCase()));
  const blocked: string[] = [];
  const originalFetch = target.fetch;
  const originalXhr = target.XMLHttpRequest;

  const guardedFetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "object" && "url" in input ? input.url : String(input);
    refuseIfRouted(url, routedHosts, blocked);
    return originalFetch(input as RequestInfo, init);
  }) as typeof globalThis.fetch;

  target.fetch = guardedFetch;

  if (originalXhr !== undefined) {
    class GuardedXhr extends originalXhr {
      public override open(
        method: string,
        url: string | URL,
        isAsync = true,
        username?: string | null,
        password?: string | null,
      ): void {
        refuseIfRouted(String(url), routedHosts, blocked);
        super.open(method, url, isAsync, username, password);
      }
    }
    target.XMLHttpRequest = GuardedXhr as unknown as typeof XMLHttpRequest;
  }

  return {
    routedHosts,
    blocked: () => [...blocked],
    release() {
      target.fetch = originalFetch;
      if (originalXhr !== undefined) target.XMLHttpRequest = originalXhr;
    },
  };
}

function refuseIfRouted(url: string, routedHosts: ReadonlySet<string>, blocked: string[]): void {
  let host: string;
  try {
    host = new URL(url, "http://localhost").hostname.toLowerCase();
  } catch {
    return;
  }
  if (!routedHosts.has(host)) return;
  blocked.push(host);
  throw new NymError(
    "bypass_detected",
    "This host must only be reached through the tunnel, and this request was not. Nothing was sent.",
    destinationOf(`https://${host}`),
  );
}
