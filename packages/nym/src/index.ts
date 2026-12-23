// @nullfetch/nym: tunnel setup, a routed fetch that fails closed, a viem transport, and the
// Routing Report.
//
// I12: in Nym mode nothing may reach a routed host directly. Nothing here falls back to a direct
// connection under any timeout, in development as much as in production.

export { NYM_ERROR_CODES, NymError, isNymError } from "./errors.ts";
export type { NymErrorCode } from "./errors.ts";
export { classifyConnection, createBypassDetector } from "./detect.ts";
export type { BypassCheck, BypassDetector, DeclaredFlow, DirectConnection, Phase } from "./detect.ts";
export { createNymFetch } from "./fetch.ts";
export type { NymFetchOptions, RoutedFlow } from "./fetch.ts";
export { installLeakGuard } from "./guard.ts";
export type { LeakGuard, LeakGuardTarget } from "./guard.ts";
export { REPORT_CAVEAT, buildRoutingReport, formatRoutingReport } from "./report.ts";
export type { BuildReportOptions, CoverTraffic, LatencySummary, OutboundFlow, RoutingReport } from "./report.ts";
export { openRoute } from "./route.ts";
export { assertRoutable, destinationOf, isRoutable } from "./routable.ts";
export {
  ECHO_SERVICES,
  EXIT_SET_URL,
  checkSourceAddress,
  classifyNymSource,
  readEchoAddress,
  truncate,
} from "./source-check.ts";
export type { SourceCheck, SourceCheckOptions } from "./source-check.ts";
export { DNS_TIMEOUT_MS, ROUTED_TIMEOUT_MS, SLOW_LINK, SETUP_TIMEOUT_MS, createTunnel } from "./tunnel.ts";
export type { MixDriver, SetupOptions, Tunnel, TunnelOptions, TunnelStateName } from "./tunnel.ts";
export { nymHttpTransport } from "./transport.ts";
export type { NymTransportOptions } from "./transport.ts";
