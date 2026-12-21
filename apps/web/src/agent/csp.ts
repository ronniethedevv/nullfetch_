/**
 * The agent console's Content Security Policy.
 *
 * This page is the only one that routes traffic, so it is the only one that can leak a caller's
 * address by reaching a routed host directly. The policy is its backstop, and the leak guard in
 * `@nullfetch/nym` is the other half: the guard wraps `fetch` and `XMLHttpRequest` and sees
 * nothing else, so `sendBeacon`, `EventSource`, `WebSocket`, an `<img src>` or a cross-origin
 * iframe are the policy's to stop. That is why `default-src` is tight and `img-src`,
 * `script-src`, `form-action` and `frame-src` are each named: none of them falls back to
 * `connect-src`.
 *
 * Three things here are not obvious and each was learned the hard way:
 *
 * - `worker-src 'self' blob:` or the mixnet's Web Worker is blocked and setup fails with an error
 *   that never mentions CSP.
 * - `connect-src` needs `wss:` broadly, because gateway hostnames come from the runtime topology
 *   and are not known when this policy is written, plus the nym-api host for the bootstrap.
 * - The routed hosts are deliberately absent, so the browser refuses every HTTP-shaped path to the
 *   seller whatever the page's own code does: `fetch`, `XMLHttpRequest`, `EventSource`,
 *   `sendBeacon`, an `<img src>`, a script, a form and a frame. Traffic to the seller leaves over
 *   the gateway websocket, which `wss:` covers, so routing still works.
 *
 *   One hole stays open, and this is the place to say so plainly rather than in a claim the policy
 *   cannot keep: `wss:` is a scheme source and matches every host, the seller's included. Page code
 *   that opened `new WebSocket("wss://" + sellerHost)` would connect straight to the seller, which
 *   hands them the caller's address, and the leak guard does not wrap `WebSocket` either. Listing
 *   gateway hostnames instead is not available, because the topology picks them at runtime. What
 *   holds the line is that nothing in this page opens a WebSocket, which is a property of the code
 *   rather than of the policy. It is in the limitations on the privacy page as well.
 *
 * It has to be a response header. A server-set `default-src` or `script-src` overrides a `<meta>`
 * tag, and a `<meta>` tag cannot carry `frame-ancestors` at all.
 */
export interface CspOptions {
  /** The nym-api host the tunnel bootstraps from. */
  nymApi?: string;
  /** Echo services used for the source-address comparison, which is the one direct leg. */
  echoServices?: readonly string[];
  /** Relaxations the dev server needs and production must not have. */
  dev?: boolean;
}

export const NYM_API_ORIGIN = "https://validator.nymtech.net";

/**
 * The paths the policy is served on.
 *
 * Vite serves the page at `/agent.html` in development and most hosts keep that path, but a host
 * that strips the extension serves the same document at `/agent`, so both get the header.
 */
export const AGENT_PATHS: readonly string[] = ["/agent.html", "/agent"];

export const DEFAULT_ECHO_ORIGINS: readonly string[] = [
  "https://api.ipify.org",
  "https://icanhazip.com",
  "https://checkip.amazonaws.com",
];

export function agentCsp(options: CspOptions = {}): string {
  const nymApi = options.nymApi ?? NYM_API_ORIGIN;
  const echo = options.echoServices ?? DEFAULT_ECHO_ORIGINS;
  const dev = options.dev === true;

  const connect = [
    "'self'",
    // Gateway hostnames come from the topology at runtime, so they cannot be listed.
    "wss:",
    nymApi,
    ...echo,
  ];
  // Vite's dev client talks to its own websocket and fetches modules over http.
  if (dev) connect.push("ws:", "http://localhost:*", "http://127.0.0.1:*");

  const directives: [string, string[]][] = [
    ["default-src", ["'none'"]],
    // 'wasm-unsafe-eval' and nothing wider: the mixnet is WebAssembly, and without it the tunnel
    // cannot start. It does not permit eval of JavaScript.
    ["script-src", dev ? ["'self'", "'wasm-unsafe-eval'", "'unsafe-inline'"] : ["'self'", "'wasm-unsafe-eval'"]],
    ["worker-src", ["'self'", "blob:"]],
    ["style-src", ["'self'", "'unsafe-inline'"]],
    ["img-src", ["'self'", "data:"]],
    ["font-src", ["'self'"]],
    ["connect-src", connect],
    ["form-action", ["'none'"]],
    ["frame-src", ["'none'"]],
    ["frame-ancestors", ["'none'"]],
    ["base-uri", ["'none'"]],
    ["object-src", ["'none'"]],
  ];

  return directives.map(([name, values]) => `${name} ${values.join(" ")}`).join("; ");
}

/** Every host the policy lets this page open a connection to, for the tests and the page's own copy. */
export function connectHosts(policy: string): string[] {
  const directive = policy
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("connect-src "));
  if (directive === undefined) return [];
  return directive
    .slice("connect-src ".length)
    .split(/\s+/)
    .filter((value) => value.length > 0);
}
