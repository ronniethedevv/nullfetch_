import type { BypassCheck, DirectConnection } from "./detect.ts";
import type { RoutedFlow } from "./fetch.ts";
import type { NymSourceRole, SourceCheck } from "./source-check.ts";

/**
 * What a Routing Report is, and what it is not.
 *
 * This text ships inside every report, because a file called `routing-report.json` with
 * `pass: true` in it invites a stronger reading than the evidence supports.
 */
export const REPORT_CAVEAT = [
  "This report proves that an intermediary relayed the traffic, that the source address the",
  "destination saw belongs to Nym's published set of active exit gateways, and that no direct",
  "connection of the observed class was made during the run. It proves nothing about mixing,",
  "nothing about timing correlation by someone watching both ends, and nothing about any run but",
  "this one. In Node it is also self-attestation: the same codebase audits itself, against a demo",
  "seller that is also ours.",
].join(" ");

/**
 * The same text for a run that could not read Nym's exit set.
 *
 * A run passes without that check, because the gateway list lives on an endpoint this repository
 * does not control and a report should not go red for Nym having a bad day. What a report must not
 * do is keep claiming the check as proven: `REPORT_CAVEAT` states the gateway membership as a
 * finding, and a reader has no way to tell from that sentence that it was never established. The
 * middle claim is dropped here rather than softened, so the text says only what the run did.
 */
export const REPORT_CAVEAT_EXIT_SET_UNKNOWN = [
  "This report proves that an intermediary relayed the traffic and that no direct connection of the",
  "observed class was made during the run. Nym's published set of active exit gateways could not be",
  "read on this run, so whether the source address the destination saw belongs to that set is NOT",
  "established here: see `sourceAddress.routedSourceRole`. It proves nothing about mixing,",
  "nothing about timing correlation by someone watching both ends, and nothing about any run but",
  "this one. In Node it is also self-attestation: the same codebase audits itself, against a demo",
  "seller that is also ours.",
].join(" ");

/**
 * The same text for a run whose address is a published Nym node but not an active exit gateway.
 *
 * It is a weaker finding than `REPORT_CAVEAT` and a stronger one than nothing, so it gets its own
 * sentence rather than borrowing either. A reader who sees this knows a Nym node relayed the call
 * and that Nym was not advertising it as an exit gateway at the time, which is worth knowing and
 * is not a defect in anything here.
 */
export const REPORT_CAVEAT_PUBLISHED_NODE = [
  "This report proves that an intermediary relayed the traffic, that the source address the",
  "destination saw belongs to Nym's published set of nodes though not to the active exit-gateway",
  "subset of it, and that no direct connection of the observed class was made during the run. It",
  "proves nothing about mixing, nothing about timing correlation by someone watching both ends, and",
  "nothing about any run but this one. In Node it is also self-attestation: the same codebase audits",
  "itself, against a demo seller that is also ours.",
].join(" ");

/** The same text for a run whose address is in neither list, which is the failing case. */
export const REPORT_CAVEAT_NOT_PUBLISHED = [
  "This run FAILED. An intermediary relayed the traffic and no direct connection of the observed",
  "class was made, but the source address the destination saw was found in neither Nym's published",
  "set of active exit gateways nor its full published node set, so this report does not establish",
  "that the traffic left through Nym at all. It proves nothing about mixing, nothing about timing",
  "correlation by someone watching both ends, and nothing about any run but this one.",
].join(" ");

/** The sentence that ships inside the report, one per finding, so none of them overstates. */
const ABOUT_BY_ROLE: Record<NymSourceRole, string> = {
  "active-exit-gateway": REPORT_CAVEAT,
  "published-node": REPORT_CAVEAT_PUBLISHED_NODE,
  "not-published": REPORT_CAVEAT_NOT_PUBLISHED,
  unknown: REPORT_CAVEAT_EXIT_SET_UNKNOWN,
};

/** The same findings for a terminal, where the reader wants the answer before the reasoning. */
const ROLE_LINE: Record<NymSourceRole, string> = {
  "active-exit-gateway": "an active exit gateway",
  "published-node": "a published node, not in the active exit-gateway set",
  "not-published": "in neither list, so Nym routing is NOT established",
  unknown: "could not be read, so this is not proven either way",
};

export interface OutboundFlow {
  destination: string;
  purpose?: string;
  route: "nym" | "direct";
  /** Required for a direct flow: why it is not routed. */
  reason?: string;
  calls: number;
  /** Milliseconds. The median, not the mean: one slow first call would skew a mean. */
  medianMs?: number;
}

export interface LatencySummary {
  tunnelSetupMs?: number;
  routedMedianMs?: number;
  directMedianMs?: number;
}

export interface RoutingReport {
  about: string;
  generatedAt: string;
  /** False if any check failed. The agent run and the smoke test exit non-zero on false. */
  pass: boolean;
  flows: OutboundFlow[];
  sourceAddress: SourceCheck;
  bypass: BypassCheck;
  /** "reduced" when the client's steady stream of filler was stopped, "off" when all of it was. */
  coverTraffic?: CoverTraffic;
  latency: LatencySummary;
}

export type CoverTraffic = "full" | "reduced" | "off";

export interface BuildReportOptions {
  routed: readonly RoutedFlow[];
  /** Flows this run makes directly on purpose, each with its reason. */
  declaredDirect?: readonly { destination: string; reason: string; calls?: number; medianMs?: number }[];
  sourceAddress: SourceCheck;
  bypass: BypassCheck;
  coverTraffic?: CoverTraffic;
  tunnelSetupMs?: number;
  now?: () => Date;
}

/**
 * Builds the report.
 *
 * It carries no session key, no request body and no full address: the fields are counts,
 * comparisons and truncated networks.
 */
export function buildRoutingReport(options: BuildReportOptions): RoutingReport {
  const groups = new Map<string, [RoutedFlow, ...RoutedFlow[]]>();
  for (const flow of options.routed) {
    const key = JSON.stringify([flow.destination, flow.purpose]);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [flow]);
    else group.push(flow);
  }

  const flows: OutboundFlow[] = [];
  for (const calls of groups.values()) {
    const [{ destination, purpose }] = calls;
    const flow: OutboundFlow = {
      destination,
      ...(purpose === undefined ? {} : { purpose }),
      route: "nym",
      calls: calls.length,
    };
    const median = medianOf(answered(calls));
    if (median !== undefined) flow.medianMs = median;
    flows.push(flow);
  }
  for (const declared of options.declaredDirect ?? []) {
    const flow: OutboundFlow = {
      destination: declared.destination,
      route: "direct",
      reason: declared.reason,
      calls: declared.calls ?? 0,
    };
    if (declared.medianMs !== undefined) flow.medianMs = declared.medianMs;
    flows.push(flow);
  }

  const latency: LatencySummary = {};
  if (options.tunnelSetupMs !== undefined) latency.tunnelSetupMs = options.tunnelSetupMs;
  const routedMedian = medianOf(answered(options.routed));
  if (routedMedian !== undefined) latency.routedMedianMs = routedMedian;
  // The declared direct flows are what a run has to compare routed latency against: there is no
  // other direct traffic to measure, because a direct call to a routed host is the one thing this
  // package exists to prevent. With more than one declared flow this is a median of medians, which
  // is why the per-flow figures stay in `flows`.
  const directMedian = medianOf(
    (options.declaredDirect ?? []).flatMap((flow) => (flow.medianMs === undefined ? [] : [flow.medianMs])),
  );
  if (directMedian !== undefined) latency.directMedianMs = directMedian;

  // A report passes only when every check passed. The source check is the positive half and the
  // bypass check the negative one, and neither alone is the claim.
  //
  // Only `not-published` fails. `unknown` does not, because these lists come from an endpoint this
  // repository does not control and a report should not go red for Nym having a bad day. Nor does
  // `published-node`: a Nym node relayed the call, which is what the routed leg claims, and
  // whether Nym was advertising that node as an exit gateway at the time is Nym's business. The
  // cost of all this is that `pass` alone does not say which finding was reached, so the report's
  // own prose has to, and `about` below does, with a different sentence for each.
  const role = options.sourceAddress.routedSourceRole;
  const pass = options.bypass.pass && options.sourceAddress.routedSourceDiffersFromDirect && role !== "not-published";

  return {
    about: ABOUT_BY_ROLE[role],
    generatedAt: (options.now?.() ?? new Date()).toISOString(),
    pass,
    flows,
    sourceAddress: options.sourceAddress,
    bypass: options.bypass,
    ...(options.coverTraffic === undefined ? {} : { coverTraffic: options.coverTraffic }),
    latency,
  };
}

/** A short table for a terminal. The same facts as the JSON, in the order a reader needs them. */
export function formatRoutingReport(report: RoutingReport): string {
  const lines: string[] = [];
  lines.push(`Routing report  ${report.pass ? "PASS" : "FAIL"}  ${report.generatedAt}`);
  lines.push("");
  lines.push("Flows");
  for (const flow of report.flows) {
    const median = flow.medianMs === undefined ? "" : `  ${flow.medianMs}ms median`;
    const why = flow.reason ?? flow.purpose;
    const reason = why === undefined ? "" : `  (${why})`;
    lines.push(`  ${flow.route.padEnd(6)} ${flow.destination}  ${flow.calls} call(s)${median}${reason}`);
  }
  lines.push("");
  lines.push("Source address");
  lines.push(`  differs from direct: ${report.sourceAddress.routedSourceDiffersFromDirect ? "yes" : "no"}`);
  lines.push(`  in Nym's lists:      ${ROLE_LINE[report.sourceAddress.routedSourceRole]}`);
  if (report.sourceAddress.note !== undefined) lines.push(`  note: ${report.sourceAddress.note}`);
  lines.push("");
  lines.push(`Bypass check  ${report.bypass.pass ? "PASS" : "FAIL"}`);
  lines.push(`  direct connections: ${report.bypass.counts.setup} in setup, ${report.bypass.counts.app} in the app`);
  for (const bypass of report.bypass.bypasses) lines.push(`  BYPASS ${describe(bypass)}`);
  if (report.coverTraffic !== undefined) {
    lines.push("");
    lines.push(`Cover traffic  ${report.coverTraffic}`);
  }
  if (report.latency.tunnelSetupMs !== undefined) {
    lines.push("");
    lines.push(`Tunnel setup  ${report.latency.tunnelSetupMs}ms`);
  }
  if (report.latency.routedMedianMs !== undefined) {
    lines.push(`Routed median ${report.latency.routedMedianMs}ms`);
  }
  if (report.latency.directMedianMs !== undefined) {
    lines.push(`Direct median ${report.latency.directMedianMs}ms`);
  }
  return lines.join("\n");
}

function describe(connection: DirectConnection): string {
  const host = connection.host ?? "(no DNS lookup: connected straight to an address)";
  const port = connection.port === undefined ? "" : `:${connection.port}`;
  return `${host}${port} ${connection.address ?? ""}`.trim();
}

/** How long the answers took. A call that got none took as long as someone was willing to wait. */
function answered(flows: readonly RoutedFlow[]): number[] {
  return flows.filter((flow) => flow.ok).map((flow) => flow.ms);
}

function medianOf(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  const low = sorted[middle - 1];
  const high = sorted[middle];
  return low === undefined || high === undefined ? undefined : Math.round((low + high) / 2);
}
