/**
 * The live Routing Report.
 *
 * Run by hand, and by the `nym-smoke` workflow, never as part of CI: it depends on the live
 * mixnet, so a failure here is as likely to be Nym having a bad day as a bug in this repo. It
 * needs no secrets and no session: it proves that traffic leaves from somewhere else, which has to
 * be checkable before anyone has paid for anything.
 *
 * Exits non-zero when the report fails, so the workflow goes red rather than uploading a file
 * nobody reads.
 */
import { writeFile } from "node:fs/promises";
import { createBypassDetector } from "./detect.ts";
import { createNymFetch } from "./fetch.ts";
import type { RoutedFlow } from "./fetch.ts";
import { buildRoutingReport, formatRoutingReport } from "./report.ts";
import { destinationOf } from "./routable.ts";
import { ECHO_SERVICES, checkSourceAddress, truncate } from "./source-check.ts";
import { createTunnel } from "./tunnel.ts";
import type { SetupOptions } from "./tunnel.ts";

/** How many timed calls each leg makes, so the medians mean something without being slow. */
const SAMPLES = 3;
const COVER_TRAFFIC = process.env.NYM_DISABLE_COVER_TRAFFIC === "true" ? "off" : "full";

async function main(): Promise<number> {
  const reportPath = process.env.NYM_REPORT_PATH ?? "routing-report.json";
  const sellerUrl = process.env.DEMO_SELLER_URL?.trim();

  // Cover traffic and Poisson timing stay on unless this run is explicitly the comparison. Turning
  // them off lowers latency and resistance to traffic analysis, so the comparison is two runs of
  // this script and two artifacts, never a silent default.
  const setup: SetupOptions = {};
  if (process.env.NYM_DISABLE_COVER_TRAFFIC === "true") {
    setup.disableCoverTraffic = true;
    setup.disablePoissonTraffic = true;
    process.stdout.write("cover traffic and Poisson timing are OFF for this run: it is the comparison leg\n");
  }

  const declaredDirect = [
    { host: "validator.nymtech.net", reason: "Nym's published exit set, read to classify the routed address" },
    ...ECHO_SERVICES.map((service) => ({
      host: new URL(service).hostname,
      reason: "the direct leg of the source address comparison",
    })),
  ];

  const detector = createBypassDetector({ declaredDirect });
  const tunnel = createTunnel({ setup });
  const flows: RoutedFlow[] = [];

  try {
    process.stdout.write("setting up the mixnet tunnel\n");
    try {
      await tunnel.ready();
    } catch (error) {
      // A tunnel that will not come up is the common failure here, and the run still owes the
      // workflow an artifact: "it did not come up" is a result, and silence is not.
      const failed = buildRoutingReport({
        coverTraffic: COVER_TRAFFIC,
        routed: [],
        sourceAddress: {
          routedSourceDiffersFromDirect: false,
          routedSourceRole: "unknown",
          note: error instanceof Error ? error.message : "the tunnel did not come up",
        },
        bypass: detector.check(),
      });
      await writeFile(reportPath, `${JSON.stringify(failed, null, 2)}\n`, "utf8");
      process.stderr.write(`${failed.sourceAddress.note ?? "the tunnel did not come up"}\n`);
      process.stdout.write(`report written to ${reportPath}\n`);
      return 1;
    }
    process.stdout.write(`tunnel ready in ${tunnel.setupMs() ?? 0}ms\n`);
    detector.enterAppPhase();

    const nymFetch = createNymFetch(tunnel, { onFlow: (flow) => flows.push(flow) });

    process.stdout.write("comparing the source address on both paths\n");
    const sourceAddress = await checkSourceAddress({ routedFetch: nymFetch, directFetch: globalThis.fetch });

    process.stdout.write("timing both paths\n");
    const service = sourceAddress.service ?? ECHO_SERVICES[0] ?? "https://api.ipify.org";
    const routedTimes = await time(nymFetch, service, SAMPLES);
    const directTimes = await time(globalThis.fetch, service, SAMPLES);

    const seller = sellerUrl === undefined ? undefined : await askSeller(nymFetch, sellerUrl);
    if (seller !== undefined)
      process.stdout.write(`the seller saw ${seller.truncated ?? "nothing it could vouch for"}\n`);

    const setupMs = tunnel.setupMs();
    const report = buildRoutingReport({
      coverTraffic: COVER_TRAFFIC,
      routed: flows,
      declaredDirect: [
        ...declaredDirect.map((flow) => ({ destination: `${flow.host}:443`, reason: flow.reason })),
        directLeg(directTimes),
      ],
      sourceAddress,
      bypass: detector.check(),
      ...(setupMs === undefined ? {} : { tunnelSetupMs: setupMs }),
    });

    const withSeller = seller === undefined ? report : { ...report, sellerView: seller };
    await writeFile(reportPath, `${JSON.stringify(withSeller, null, 2)}\n`, "utf8");

    process.stdout.write(`\n${formatRoutingReport(report)}\n`);
    process.stdout.write(
      `\nrouted median ${median(routedTimes) ?? "n/a"}ms, direct median ${median(directTimes) ?? "n/a"}ms\n`,
    );
    process.stdout.write(`report written to ${reportPath}\n`);

    return report.pass ? 0 : 1;
  } finally {
    detector.stop();
    await tunnel.disconnect().catch(() => undefined);
  }
}

/** The unrouted baseline, as a declared flow: the comparison has no meaning without it. */
function directLeg(times: readonly number[]): {
  destination: string;
  reason: string;
  calls: number;
  medianMs?: number;
} {
  const leg: { destination: string; reason: string; calls: number; medianMs?: number } = {
    destination: "direct timing leg",
    reason: "the latency comparison needs an unrouted baseline",
    calls: times.length,
  };
  const value = median(times);
  if (value !== undefined) leg.medianMs = value;
  return leg;
}

/** Times a few calls on one path. A failed call is left out rather than counted as fast. */
async function time(fetchFn: typeof globalThis.fetch, url: string, samples: number): Promise<number[]> {
  const times: number[] = [];
  for (let index = 0; index < samples; index += 1) {
    const started = Date.now();
    try {
      const response = await fetchFn(url, { headers: { accept: "text/plain" } });
      await response.text();
      times.push(Date.now() - started);
    } catch {
      // Left out on purpose.
    }
  }
  return times;
}

/**
 * The seller's view of where the request came from.
 *
 * Only the truncated form is kept, as `/nf/whoami` itself returns: the report is uploaded as a
 * workflow artifact.
 */
async function askSeller(
  fetchFn: typeof globalThis.fetch,
  sellerUrl: string,
): Promise<{ destination: string; truncated?: string } | undefined> {
  let origin: string;
  try {
    origin = new URL(sellerUrl).origin;
  } catch {
    process.stderr.write("DEMO_SELLER_URL is not a URL, so the seller's view was not asked for\n");
    return undefined;
  }
  try {
    const response = await fetchFn(`${origin}/nf/whoami`, { headers: { accept: "application/json" } });
    if (!response.ok) return { destination: destinationOf(origin) };
    const payload = (await response.json()) as { source?: unknown; truncated?: unknown };
    const seen = typeof payload.truncated === "string" ? payload.truncated : truncate(String(payload.source ?? ""));
    return seen === undefined
      ? { destination: destinationOf(origin) }
      : { destination: destinationOf(origin), truncated: seen };
  } catch {
    process.stderr.write("the seller did not answer /nf/whoami through the tunnel\n");
    return undefined;
  }
}

function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  const low = sorted[middle - 1];
  const high = sorted[middle];
  return low === undefined || high === undefined ? undefined : Math.round((low + high) / 2);
}

const code = await main().catch((error: unknown) => {
  // A tunnel that will not come up is the common case here, and it is a failure of the run, not a
  // reason to fall back to anything.
  process.stderr.write(`${error instanceof Error ? error.message : "the smoke run failed"}\n`);
  return 1;
});

// Exit rather than set `process.exitCode` and fall off the end. The mixnet client keeps a worker
// and its wasm alive, and shutting the tunnel down does not always release the event loop, so the
// process can sit there with its work finished and the report already written. On a CI runner that
// is not a hang anyone sees: it is a job that burns its whole timeout and is then cancelled, which
// cancels the upload step too, so the run produces no artifact and reads as a failure. Everything
// that matters is on disk by this line.
process.exit(code);
