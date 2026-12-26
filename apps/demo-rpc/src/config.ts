import { loadSellerConfig, urlSetting } from "@nullfetch/gate";
import type { Env, GateConfig } from "@nullfetch/gate";
import { ABOUT, DOCS_URL, ROUTES } from "./about.ts";

/**
 * The demo seller's configuration: every gate's settings, and one JSON-RPC endpoint behind it.
 *
 * The upstream is fixed because buyers sign `/rpc`, which is this app's own path and not the
 * provider's. A provider's URL is a single endpoint, often with a key in it.
 */
export function loadConfig(env: Env): GateConfig {
  return {
    ...loadSellerConfig(env),
    upstreamUrl: urlSetting(env, "DEMO_UPSTREAM_RPC_URL"),
    forward: "fixed",
    routes: ROUTES,
    about: ABOUT,
    docsUrl: DOCS_URL,
  };
}
