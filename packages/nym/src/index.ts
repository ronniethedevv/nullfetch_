// @nullfetch/nym: tunnel setup, a routed fetch that fails closed, a viem transport, and the
// Routing Report.
//
// I12: in Nym mode nothing may reach a routed host directly. Nothing here falls back to a direct
// connection under any timeout, in development as much as in production.

export { NYM_ERROR_CODES, NymError, isNymError } from "./errors.js";
export type { NymErrorCode } from "./errors.js";
export { classifyConnection, createBypassDetector } from "./detect.js";
export type { BypassCheck, BypassDetector, DeclaredFlow, DirectConnection, Phase } from "./detect.js";
export { createNymFetch } from "./fetch.js";
export type { NymFetchOptions, RoutedFlow } from "./fetch.js";
export { installLeakGuard } from "./guard.js";
export type { LeakGuard, LeakGuardTarget } from "./guard.js";
export { REPORT_CAVEAT, buildRoutingReport, formatRoutingReport } from "./report.js";
export type { BuildReportOptions, LatencySummary, OutboundFlow, RoutingReport } from "./report.js";
export { assertRoutable, destinationOf, isRoutable } from "./routable.js";
export { ECHO_SERVICES, EXIT_SET_URL, checkSourceAddress, truncate } from "./source-check.js";
export type { SourceCheck, SourceCheckOptions } from "./source-check.js";
export { ROUTED_TIMEOUT_MS, SETUP_TIMEOUT_MS, createTunnel } from "./tunnel.js";
export type { MixDriver, SetupOptions, Tunnel, TunnelOptions, TunnelStateName } from "./tunnel.js";
export { nymHttpTransport } from "./transport.js";
export type { NymTransportOptions } from "./transport.js";
