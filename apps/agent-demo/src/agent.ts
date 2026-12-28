import { createNullFetchClient, isGateErrorCode } from "@nullfetch/client";
import type { GateErrorCode } from "@nullfetch/client";
import {
  ECHO_SERVICES,
  EXIT_SET_URL,
  buildRoutingReport,
  checkSourceAddress,
  createBypassDetector,
  createNymFetch,
  createTunnel,
  openRoute,
} from "@nullfetch/nym";
import type { BypassDetector, MixDriver, RoutedFlow, RoutingReport, SourceCheck } from "@nullfetch/nym";
import { createNodeDriver } from "@nullfetch/nym/src/node-driver.ts";
import type { NodeDriver } from "@nullfetch/nym/src/node-driver.ts";
import type { AgentOptions } from "./options.ts";

/** Why the run ended. */
export type StopReason =
  { kind: "finished" } | { kind: "gate_refused"; code: GateErrorCode } | { kind: "error"; message: string };

export interface AgentResult {
  callsServed: number;
  callsAttempted: number;
  stopped: StopReason;
  flows: RoutedFlow[];
  report?: RoutingReport;
  /** True when the run may be reported as a success: it served calls and leaked nothing. */
  ok: boolean;
}

export interface RunOptions {
  options: AgentOptions;
  /** Injected in tests, so the suite never opens a tunnel or touches a network. */
  driver?: MixDriver & Partial<Pick<NodeDriver, "connections">>;
  directFetch?: typeof globalThis.fetch;
  detector?: BypassDetector;
  /** Skips the echo-service comparison, which a unit test has no network for. */
  sourceCheck?: () => Promise<SourceCheck>;
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * One agent run.
 *
 * The agent calls the seller until its allowance runs out, the buyer revokes the session, or it
 * has made the number of calls it was asked for. A gate refusal is the expected ending, not a
 * failure: `allowance_exhausted` is what a prepaid session looks like when it is spent.
 *
 * A paid call is never retried. Aborting does not cancel a request already inside the tunnel, so
 * the gate may have served and metered one the agent never saw an answer to; repeating it would
 * pay twice for one answer.
 */
export async function runAgent(run: RunOptions): Promise<AgentResult> {
  const { options } = run;
  const log = run.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const sleep = run.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const direct = run.directFetch ?? globalThis.fetch;

  const flows: RoutedFlow[] = [];
  const routed = options.route === "nym";

  // Nym's client runs in a thread, where one whose exit is dead can be replaced. It keeps its own list of what it
  // connected to in order to build the tunnel. Anything this detector sees was opened by the agent itself.
  const detector = routed ? (run.detector ?? createBypassDetector({ declaredDirect: declaredDirect() })) : undefined;

  const driver = run.driver ?? createNodeDriver();
  const tunnel = routed
    ? createTunnel({
        checkHost: new URL(options.gate).hostname,
        driver,
        onStage: ({ step, exit }) => {
          if (step === "building" && exit > 1) log("that exit sent nothing back, trying another");
        },
      })
    : undefined;

  try {
    if (tunnel !== undefined) {
      log("setting up the mixnet tunnel");
      await tunnel.ready();
      log(`tunnel ready in ${tunnel.setupMs() ?? 0}ms`);
    }
    detector?.enterAppPhase();

    const fetchFn = tunnel === undefined ? direct : createNymFetch(tunnel, { onFlow: (flow) => flows.push(flow) });

    if (tunnel !== undefined) {
      const started = Date.now();
      await openRoute(fetchFn, options.gate);
      log(`reached the seller through the mixnet in ${Date.now() - started}ms`);
    }

    const client = createNullFetchClient({
      session: options.session,
      origin: options.gate,
      chainId: options.chainId,
      vault: options.vault,
      fetch: fetchFn,
      routed,
    });

    log(`session ${client.sessionId} calling ${options.gate}${options.path} over ${options.route}`);

    let served = 0;
    let attempted = 0;
    let stopped: StopReason = { kind: "finished" };

    for (let index = 0; index < options.calls; index += 1) {
      attempted += 1;
      const body = JSON.stringify({ jsonrpc: "2.0", id: index + 1, method: "eth_blockNumber", params: [] });
      let response: Response;
      try {
        response = await client.fetch(`${options.gate}${options.path}`, { method: "POST", body });
      } catch (error) {
        stopped = { kind: "error", message: error instanceof Error ? error.message : "the call failed" };
        log(`call ${attempted} failed: ${stopped.kind === "error" ? stopped.message : ""}`);
        break;
      }

      if (response.ok) {
        served += 1;
        log(`call ${attempted}: ${await describe(response)}`);
      } else {
        const code = await refusalCode(response);
        if (code !== undefined) {
          stopped = { kind: "gate_refused", code };
          log(`call ${attempted}: the gate refused with ${code}`);
        } else {
          stopped = { kind: "error", message: `the seller answered ${response.status}` };
          log(`call ${attempted}: the seller answered ${response.status}`);
        }
        break;
      }

      if (index + 1 < options.calls && options.delayMs > 0) await sleep(options.delayMs);
    }

    log(`${served} call(s) served of ${attempted} attempted`);

    const result: AgentResult = {
      callsServed: served,
      callsAttempted: attempted,
      stopped,
      flows,
      ok: served > 0 && stopped.kind !== "error",
    };

    if (routed && detector !== undefined && tunnel !== undefined) {
      const source =
        run.sourceCheck !== undefined
          ? await run.sourceCheck()
          : await checkSourceAddress({ routedFetch: createNymFetch(tunnel), directFetch: direct });

      const setupMs = tunnel.setupMs();
      const seen = detector.check();
      const setup = seen.counts.setup + ((await driver.connections?.()) ?? []).length;
      result.report = buildRoutingReport({
        routed: flows,
        coverTraffic: "full",
        declaredDirect: declaredDirect().map((flow) => ({ destination: `${flow.host}:443`, reason: flow.reason })),
        sourceAddress: source,
        bypass: { ...seen, counts: { ...seen.counts, setup } },
        ...(setupMs === undefined ? {} : { tunnelSetupMs: setupMs }),
      });
      // A bypass fails the run whatever else happened: Node cannot stop one in-process, so
      // failing afterwards is the only enforcement there is.
      result.ok = result.ok && result.report.pass;
    }

    return result;
  } finally {
    detector?.stop();
    if (tunnel !== undefined) await tunnel.disconnect().catch(() => undefined);
  }
}

/**
 * The direct connections this run makes on purpose.
 *
 * The Zama relayer is the one that matters for the payment path: `@zama-fhe/sdk` 3.9.2 exposes
 * headers, query, retries and timeouts for relayer requests but no fetch hook, so encrypted inputs
 * and user decryption go out directly. It is declared here rather than silently allowed, and it is
 * in the report.
 *
 * The other two entries are the Routing Report's own measurement method, not the app's traffic.
 * `checkSourceAddress` deliberately asks an echo service twice, once through the tunnel and once
 * directly, because a source address is only evidence when there is something to compare it with,
 * and it reads Nym's published exit set to decide whether the routed address belongs to an exit
 * gateway. Both happen after `enterAppPhase()`, so a detector that was not told about them reports
 * the report's own comparison leg as a bypass and fails the run. That is what used to happen: the
 * list held the relayer alone, so `npm run agent --route nym` could never pass its own check,
 * whatever the tunnel did.
 */
function declaredDirect(): Array<{ host: string; reason: string }> {
  return [
    {
      // Read off `bscTestnet.relayerUrl` in @zama-fhe/sdk 3.9.2, not from memory: a wrong host
      // here would be declared as allowed while the real one was reported as a bypass.
      host: "relayer.testnet.zama.org",
      reason: "the Zama SDK 3.9.2 exposes no fetch hook, so relayer calls cannot be routed",
    },
    {
      host: new URL(EXIT_SET_URL).hostname,
      reason: "Nym's published exit set, read to classify the routed address",
    },
    ...ECHO_SERVICES.map((service) => ({
      host: new URL(service).hostname,
      reason: "the direct leg of the source address comparison",
    })),
  ];
}

async function describe(response: Response): Promise<string> {
  try {
    const payload = (await response.clone().json()) as { result?: unknown };
    return `${response.status} result ${String(payload.result ?? "")}`;
  } catch {
    return String(response.status);
  }
}

/** The gate's refusal code, when the body carries one. */
async function refusalCode(response: Response): Promise<GateErrorCode | undefined> {
  try {
    const payload = (await response.clone().json()) as { error?: unknown };
    return isGateErrorCode(payload.error) ? payload.error : undefined;
  } catch {
    return undefined;
  }
}
