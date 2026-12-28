import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Header } from "../components/Header.tsx";
import { SlowLink } from "../components/SlowLink.tsx";
import { CopyButton } from "../components/Value.tsx";
import { readDeployment } from "../lib/deployment.ts";
import { appLinks } from "../lib/nav.ts";
// Imported file by file rather than through `@nullfetch/nym`: its index re-exports the Node bypass
// detector, which pulls `node:diagnostics_channel` into the bundle.
import { createNymFetch } from "../../../../packages/nym/src/fetch.ts";
import { installLeakGuard } from "../../../../packages/nym/src/guard.ts";
import { EXIT_CHECK_MS, SETUP_TIMEOUT_MS, SLOW_LINK, createTunnel } from "../../../../packages/nym/src/tunnel.ts";
import type { LeakGuard } from "../../../../packages/nym/src/guard.ts";
import type { RoutedFlow } from "../../../../packages/nym/src/fetch.ts";
import type { RoutingReport } from "../../../../packages/nym/src/report.ts";
import type { SetupStage, Tunnel } from "../../../../packages/nym/src/tunnel.ts";
import {
  buildPageReport,
  classifyRefusals,
  compareSourceAddress,
  comparisonSentence,
  reportVerdict,
  routingLine,
  sendTestCall,
} from "./run.ts";
import type { CallResult, CallStage, DirectRefusal, Route, SourceComparison } from "./run.ts";

/**
 * The agent console.
 *
 * It is a separate page from the dashboards, and not only for the Content Security Policy. It
 * holds no wallet and no FHE SDK: nothing here needs a signature from a person, because the whole
 * point is that an agent calls with a session key and no wallet at all. Keeping the providers out
 * also keeps the policy small, since a wallet connector would need its own origins in
 * `connect-src`.
 */

/** BSC testnet. Written here rather than imported from the wagmi config, which would pull wagmi in. */
const CHAIN_ID = 97;

type TunnelPhase = "idle" | "connecting" | "ready" | "failed";

const FIRST_STAGE: SetupStage = { step: "building", exit: 1 };

/** Not connected is where everyone starts, so it is not dressed as a warning. */
const PHASE_PILL: Record<TunnelPhase, { text: string; tone: string }> = {
  idle: { text: "Not connected", tone: "" },
  connecting: { text: "Connecting", tone: "warn" },
  ready: { text: "Tunnel ready", tone: "ok" },
  failed: { text: "Tunnel failed", tone: "err" },
};

export function Console(): React.ReactElement {
  const deployment = readDeployment(CHAIN_ID);
  const vault = deployment.status === "ready" ? deployment.deployment.vault : undefined;

  const demoSeller = deployment.status === "ready" ? deployment.deployment.demoSeller : undefined;

  const [sellerOrigin, setSellerOrigin] = useState<string>(
    (import.meta.env.VITE_DEMO_SELLER_ORIGIN as string | undefined) ?? demoSeller?.origin ?? "",
  );
  const [session, setSession] = useState("");
  const [route, setRoute] = useState<Route>("nym");

  const [phase, setPhase] = useState<TunnelPhase>("idle");
  const [tunnelError, setTunnelError] = useState<string | undefined>(undefined);
  const [setupMs, setSetupMs] = useState<number | undefined>(undefined);
  // Asked before connecting and fixed after: the client takes its settings once per tunnel.
  const [slowLink, setSlowLink] = useState(false);
  const [setupStage, setSetupStage] = useState<SetupStage>(FIRST_STAGE);
  const [remainingMs, setRemainingMs] = useState<number>(SETUP_TIMEOUT_MS);

  const [flows, setFlows] = useState<RoutedFlow[]>([]);
  const [call, setCall] = useState<CallResult | undefined>(undefined);
  const [stage, setStage] = useState<CallStage | undefined>(undefined);
  const calling = stage !== undefined;
  const [comparison, setComparison] = useState<SourceComparison | undefined>(undefined);
  const [comparing, setComparing] = useState(false);
  const [report, setReport] = useState<RoutingReport | undefined>(undefined);

  const tunnelRef = useRef<Tunnel | undefined>(undefined);
  const guardRef = useRef<LeakGuard | undefined>(undefined);
  // Hosts this page was told to try directly, counted per host. The guard records refusals but not
  // who asked for them, and a refusal nobody asked for is the one that fails the report.
  const deliberateRef = useRef<Map<string, number>>(new Map());

  const sellerHost = useMemo(() => hostOf(sellerOrigin), [sellerOrigin]);

  /**
   * The leak guard, reinstalled whenever the seller changes.
   *
   * It wraps the page's own `fetch`, so the routed path must not go through it: routed calls use
   * the tunnel's fetch directly, which the guard never sees.
   */
  useEffect(() => {
    guardRef.current?.release();
    guardRef.current = undefined;
    deliberateRef.current = new Map();
    if (sellerHost === undefined) return;
    guardRef.current = installLeakGuard(window, { routedHosts: [sellerHost] });
    return () => {
      guardRef.current?.release();
      guardRef.current = undefined;
    };
  }, [sellerHost]);

  useEffect(() => {
    if (phase !== "connecting") return;
    const started = Date.now();
    // Each step has its own limit, so the count starts again with each.
    const limit = setupStage.step === "building" ? SETUP_TIMEOUT_MS : EXIT_CHECK_MS;
    setRemainingMs(limit);
    const timer = setInterval(() => {
      setRemainingMs(Math.max(0, limit - (Date.now() - started)));
    }, 1000);
    return () => clearInterval(timer);
  }, [phase, setupStage]);

  const connect = useCallback(async (): Promise<void> => {
    setPhase("connecting");
    setTunnelError(undefined);
    setSetupStage(FIRST_STAGE);
    // A fresh tunnel each attempt. The old one memoized its own setup, and a retry has to be a
    // real attempt rather than the first failure handed back again.
    const tunnel = createTunnel({
      ...(sellerHost === undefined ? {} : { checkHost: sellerHost }),
      ...(slowLink ? { setup: SLOW_LINK } : {}),
      onStage: setSetupStage,
    });
    tunnelRef.current = tunnel;
    try {
      await tunnel.ready();
      setPhase("ready");
      setSetupMs(tunnel.setupMs());
    } catch (error) {
      // Let go of, or the next send would quietly start building another one under a card that says it failed.
      if (tunnelRef.current === tunnel) tunnelRef.current = undefined;
      setPhase("failed");
      setTunnelError(error instanceof Error ? error.message : "The tunnel did not come up.");
    }
  }, [sellerHost, slowLink]);

  useEffect(() => {
    return () => {
      // The page is going away, so a driver that refuses to shut down cleanly has nothing left to
      // break. Without the catch it would be an unhandled rejection on every unmount.
      void tunnelRef.current?.disconnect().catch(() => undefined);
    };
  }, []);

  const routedFetch = useCallback((): typeof globalThis.fetch => {
    const tunnel = tunnelRef.current;
    if (tunnel === undefined) {
      // Worth reading, because pressing Send before connecting is how most people meet this rule:
      // the page would rather send nothing than send it directly.
      throw new Error(
        "Private routing is on and the tunnel is not up, so nothing was sent. There is no direct fallback: connect the tunnel above and send it again.",
      );
    }
    return createNymFetch(tunnel, {
      onFlow: (flow) => setFlows((previous) => [...previous, flow]),
    });
  }, []);

  /*
   * What the guard refused, polled.
   *
   * This used to be a memo over the page's own events, which meant the report only ever saw
   * refusals that this page's clicks had caused. The guard refuses every direct request to a routed
   * host, whoever made it, and a refusal nobody asked for is the one that matters most: it is what
   * marks a bypass and fails the report. The guard holds no listener, so it is read on a timer, the
   * same two seconds the buyer app uses, and again right after anything this page sends.
   *
   * The length check keeps the array's identity stable, so a quiet poll causes no render.
   */
  const [refusals, setRefusals] = useState<readonly DirectRefusal[]>([]);
  const readRefusals = useCallback((): void => {
    const next = classifyRefusals(guardRef.current?.blocked() ?? [], deliberateRef.current);
    setRefusals((previous) => (previous.length === next.length ? previous : next));
  }, []);

  useEffect(() => {
    readRefusals();
    const timer = setInterval(readRefusals, 2000);
    return () => clearInterval(timer);
  }, [readRefusals]);

  /** A tunnel nothing gets through is not one to keep. Closing it brings back the button and the slow-connection choice. */
  const closeDeadTunnel = useCallback(async (): Promise<void> => {
    const tunnel = tunnelRef.current;
    tunnelRef.current = undefined;
    await tunnel?.disconnect().catch(() => undefined);
    setPhase("failed");
    setTunnelError("The tunnel came up, but the seller did not answer through it, so it has been closed.");
  }, []);

  const onSend = useCallback(async (): Promise<void> => {
    if (vault === undefined || sellerHost === undefined) return;
    setStage(route === "nym" ? "finding" : "sending");
    setCall(undefined);
    try {
      if (route === "direct") {
        const seen = deliberateRef.current.get(sellerHost) ?? 0;
        deliberateRef.current.set(sellerHost, seen + 1);
      }
      const fetchImpl = route === "nym" ? routedFetch() : window.fetch.bind(window);
      const result = await sendTestCall({
        session,
        origin: sellerOrigin,
        chainId: CHAIN_ID,
        vault,
        route,
        fetchImpl,
        onStage: setStage,
      });
      setCall(result);
      if (result.unreached === true) await closeDeadTunnel();
    } catch (error) {
      setCall({ ok: false, ms: 0, message: error instanceof Error ? error.message : "The call could not be sent." });
    } finally {
      setStage(undefined);
      readRefusals();
    }
  }, [vault, sellerHost, route, session, sellerOrigin, routedFetch, readRefusals, closeDeadTunnel]);

  const onCompare = useCallback(async (): Promise<void> => {
    if (sellerHost === undefined) return;
    setComparing(true);
    setComparison(undefined);
    try {
      const result = await compareSourceAddress({
        directFetch: window.fetch.bind(window),
        routedFetch: routedFetch(),
        sellerOrigin,
      });
      setComparison(result);
      if (result.unreached === true) await closeDeadTunnel();
    } catch (error) {
      setComparison({
        check: {
          routedSourceDiffersFromDirect: false,
          routedSourceRole: "unknown",
          note: error instanceof Error ? error.message : "The comparison could not be made.",
        },
        directCalls: 0,
      });
    } finally {
      setComparing(false);
      readRefusals();
    }
  }, [sellerHost, sellerOrigin, routedFetch, readRefusals, closeDeadTunnel]);

  const onReport = useCallback((): void => {
    const source = comparison?.check ?? {
      routedSourceDiffersFromDirect: false,
      routedSourceRole: "unknown" as const,
      note: "The source address was not compared in this page session.",
    };
    setReport(
      buildPageReport({
        flows,
        refusals,
        source,
        coverTraffic: slowLink ? "reduced" : "full",
        ...(setupMs === undefined ? {} : { tunnelSetupMs: setupMs }),
        ...(comparison?.directMs === undefined ? {} : { directEchoMs: comparison.directMs }),
        ...(comparison?.check.service === undefined ? {} : { echoService: comparison.check.service }),
        // `routedSource` is set only on the path that reached `isKnownNymExit`, so it is the one
        // honest signal that the exit set was actually fetched.
        ...(comparison?.check.routedSource === undefined ? {} : { exitSetFetched: true }),
      }),
    );
  }, [comparison, flows, refusals, setupMs, slowLink]);

  /*
   * Deliberately not gated on `phase`, which is where "Compare the two" differs.
   *
   * A send in Nym mode with no tunnel fails closed and says so: "Private routing is on and the
   * tunnel is not up, so nothing was sent." That sentence is the page's whole argument happening in
   * front of the person, so it is worth more pressed than greyed out. A comparison without a routed
   * leg has nothing to compare, so refusing it early teaches nobody anything, which is why that
   * button does wait for the tunnel.
   *
   * This was gated on `phase` once, for consistency with that button. The consistency was only
   * skin deep: the two fail for different reasons and should behave differently.
   */
  const canSend = session.trim().length > 0 && sellerHost !== undefined && vault !== undefined && !calling;

  return (
    <>
      <Header
        home="/"
        links={appLinks("console", "/")}
        action={
          <a className="btn" href="/#/buyer">
            Open the app
          </a>
        }
      />
      <main className="wrap screen console">
        <header className="title">
          <h1>Agent console</h1>
          <p>
            An agent pays for API calls with a session key and no wallet. Do the same here: sign one request, send it
            through the Nym mixnet, and see what address reached the seller.
          </p>
          <details className="more">
            <summary>What this page keeps, and why nothing goes around the mixnet</summary>
            <p>
              The session string stays in this tab's memory and is gone when you close it. Nym's client keeps a
              throwaway key in this browser for the connection. Every connection makes a new one, and old ones are
              cleared.
            </p>
            <p>
              The page's own security policy names no host for the seller, so a direct request to it is refused rather
              than sent.
            </p>
          </details>
        </header>

        <TunnelCard
          phase={phase}
          error={tunnelError}
          setupMs={setupMs}
          stage={setupStage}
          remainingMs={remainingMs}
          slowLink={slowLink}
          onSlowLink={setSlowLink}
          onConnect={() => void connect()}
        />

        <div className="card w7">
          <h2>The call</h2>
          <label>
            Seller origin
            <input
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://demo.example"
              value={sellerOrigin}
              onChange={(event) => setSellerOrigin(event.target.value)}
            />
          </label>
          {demoSeller !== undefined && sellerOrigin === demoSeller.origin ? (
            <p className="dim small">
              This is the demo seller, listing #{demoSeller.apiId}. To pay it,{" "}
              <a href={`/#/buyer?api=${demoSeller.apiId}`}>approve an app</a> and paste its session string below.
            </p>
          ) : (
            // Said here rather than only in the README, because this is the field a reader fills in before
            // finding out. A seller on your own machine cannot stand in: 127.0.0.1 is the gateway's own machine
            // by the time the call gets there. The port and the scheme are what Nym's exit policy accepts.
            <p className="dim small">
              An https address on port 443, with no path. One on your own machine will not do, because the call leaves
              the mixnet at a gateway elsewhere.
            </p>
          )}

          <label>
            Session string
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="12:0x…"
              value={session}
              onChange={(event) => setSession(event.target.value)}
            />
          </label>
          <p className="dim small">
            Shown once, when you approve an app. Anyone holding it can spend up to that app's cap.
          </p>

          <fieldset>
            <legend>Route</legend>
            <div className="seg">
              <label>
                <input type="radio" name="route" checked={route === "nym"} onChange={() => setRoute("nym")} />
                Through Nym
              </label>
              <label>
                <input type="radio" name="route" checked={route === "direct"} onChange={() => setRoute("direct")} />
                Direct
              </label>
            </div>
          </fieldset>
          {route === "direct" ? (
            <p className="dim small">
              This does not work, and is here to show that it does not: the page refuses a direct connection to the
              seller, and so does the browser.
            </p>
          ) : null}

          <div className="row">
            <button type="button" className="primary" disabled={!canSend} onClick={() => void onSend()}>
              {stage === "finding" ? "Finding the seller" : calling ? "Sending" : "Send a test call"}
            </button>
          </div>
          {vault === undefined ? (
            <p className="notice err">
              This build has no vault address for chain {CHAIN_ID}, so nothing can be signed.
            </p>
          ) : null}
          <CallCard result={call} stage={stage} slowLink={slowLink} />
        </div>

        <div className="card w5 fill">
          <h2>Where the seller thinks you are</h2>
          <p className="dim small">
            Asks an echo service for your own address directly, and the seller for the one it sees through the mixnet.
          </p>
          <div className="row">
            <button
              type="button"
              disabled={comparing || phase !== "ready" || sellerHost === undefined}
              onClick={() => void onCompare()}
            >
              {comparing ? "Asking" : "Compare the two"}
            </button>
          </div>
          {phase !== "ready" ? <p className="dim small">The tunnel has to be up first.</p> : null}
          <ComparisonCard comparison={comparison} />
        </div>

        <div className="card">
          <h2>Routing</h2>
          <p className="mono small">{routingLine(flows, refusals, comparison?.directCalls ?? 0)}</p>
          <dl className="figures">
            <div>
              <dt>Tunnel setup</dt>
              <dd>{msOf(setupMs)}</dd>
            </div>
            <div>
              <dt>Routed median</dt>
              <dd>{msOf(medianOf(flows.filter((flow) => flow.ok).map((flow) => flow.ms)))}</dd>
            </div>
            <div>
              <dt>Direct echo</dt>
              <dd>{msOf(comparison?.directMs)}</dd>
            </div>
          </dl>
          <div className="row">
            <button type="button" onClick={onReport}>
              Build the routing report
            </button>
            {report === undefined ? null : <CopyButton text={JSON.stringify(report, null, 2)} label="Copy as JSON" />}
          </div>
          {report === undefined ? null : <ReportCard report={report} />}
        </div>
      </main>
    </>
  );
}

function TunnelCard(props: {
  phase: TunnelPhase;
  error: string | undefined;
  setupMs: number | undefined;
  stage: SetupStage;
  remainingMs: number;
  slowLink: boolean;
  onSlowLink: (slow: boolean) => void;
  onConnect: () => void;
}): React.ReactElement {
  const { phase, error, setupMs, stage, remainingMs, slowLink, onSlowLink, onConnect } = props;
  return (
    <div className="card w5">
      <div className="spread">
        <h2>Mixnet</h2>
        <span className={`pill ${PHASE_PILL[phase].tone}`}>{PHASE_PILL[phase].text}</span>
      </div>
      {phase === "idle" ? (
        <>
          <p>
            Connecting downloads Nym's client, around 28 MB, and then builds a route through the mixnet. The first
            connection takes several seconds.
          </p>
          <SlowLink checked={slowLink} disabled={false} onChange={onSlowLink} />
          <div className="row">
            <button type="button" onClick={onConnect}>
              Connect to the mixnet
            </button>
          </div>
        </>
      ) : null}
      {phase === "connecting" ? (
        <p className="dim">
          {stage.exit > 1 ? "The first exit gateway sent nothing back, so this is trying another one. " : ""}
          {stage.step === "building"
            ? "Connecting. The first connection takes several seconds."
            : "Connected. Checking that something comes back through the exit."}{" "}
          Giving up in {Math.ceil(remainingMs / 1000)}s.
        </p>
      ) : null}
      {phase === "ready" ? (
        <p className="notice ok">
          The tunnel is up{setupMs === undefined ? "" : `, after ${(setupMs / 1000).toFixed(1)}s`}. Routed calls leave
          through it, and nothing falls back to a direct connection.
          {slowLink ? " It is sending less filler, because you said your connection is slow." : ""}
        </p>
      ) : null}
      {phase === "failed" ? (
        <>
          {/* The sentence belongs to the fallback, not to both. Every tunnel error from
              @nullfetch/nym already ends with it, so appending it here read "Nothing was sent.
              Nothing was sent." for the one case a reader most needs to trust. */}
          <p className="notice err">{error ?? "The tunnel did not come up. Nothing was sent."}</p>
          <SlowLink checked={slowLink} disabled={false} onChange={onSlowLink} />
          <div className="row">
            <button type="button" onClick={onConnect}>
              Try again
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function CallCard({
  result,
  stage,
  slowLink,
}: {
  result: CallResult | undefined;
  stage: CallStage | undefined;
  slowLink: boolean;
}): React.ReactElement | null {
  if (stage === "finding") {
    return (
      <p className="dim">
        Finding the seller through the mixnet. The first time takes a few seconds, or up to two minutes on a slow
        connection. This part is free, and nothing is signed until the seller answers.
      </p>
    );
  }
  if (stage === "sending") return <p className="dim">Signing and sending the paid call.</p>;
  if (result === undefined) return null;
  if (result.ok) {
    return (
      <>
        <p className="notice ok">
          The seller served it in {result.ms} ms
          {result.blockNumber === undefined ? "" : ` and answered with block ${result.blockNumber.toString(10)}`}.
        </p>
        <SentCall result={result} />
        {result.answer === undefined ? null : <pre className="snippet">{result.answer}</pre>}
      </>
    );
  }
  return (
    <>
      <p className="notice err">
        {result.message ?? "The call failed."}
        {result.code === undefined ? "" : ` (${result.code})`}
      </p>
      <SentCall result={result} />
      {result.unreached === true && !slowLink ? (
        <p>
          Try again with a new tunnel. If it keeps happening, your upload is probably too slow for the filler Nym's
          client sends: turn on "My connection is slow" before you connect.
        </p>
      ) : null}
    </>
  );
}

/** Which call it was and what it cost, since the seller chose it and not the person who pressed the button. */
function SentCall({ result: { sent, units } }: { result: CallResult }): React.ReactElement | null {
  if (sent === undefined) return null;
  const cost =
    units === undefined
      ? ""
      : units === 0
        ? "It was free."
        : `It cost ${units === 1 ? "" : `${units} times `}the seller's price per call.`;
  return (
    <p className="dim small">
      Sent the seller's own example,{" "}
      <span className="mono">
        {sent.method} {sent.path}
      </span>
      : {sent.description} {cost}
    </p>
  );
}

function ComparisonCard({ comparison }: { comparison: SourceComparison | undefined }): React.ReactElement | null {
  if (comparison === undefined) return null;
  return (
    <>
      <div className="readouts">
        <Readout label="Your address" value={comparison.yourAddress} />
        <Readout label="What the seller saw" value={comparison.sellerSaw} />
      </div>
      <p className={comparison.check.routedSourceDiffersFromDirect ? "notice ok" : "notice warn"}>
        {comparisonSentence(comparison.check)}
      </p>
      <p className="dim small">
        The report keeps only the comparison and a truncated form of each address, because it is meant to be shared.
      </p>
    </>
  );
}

function ReportCard({ report }: { report: RoutingReport }): React.ReactElement {
  return (
    <>
      <p className={report.pass ? "notice ok" : "notice err"}>{reportVerdict(report)}</p>
      <div className="app-rows">
        {report.flows.map((flow) => (
          <div className="app-row" key={`${flow.route}:${flow.destination}`}>
            <div className="row-head">
              <span className="mono">{flow.destination}</span>
              <span className={`pill ${flow.route === "nym" ? "ok" : "warn"}`}>{flow.route}</span>
            </div>
            <p className="dim small">
              {flow.calls} call{flow.calls === 1 ? "" : "s"}
              {flow.medianMs === undefined ? "" : `, ${flow.medianMs} ms median`}
              {flow.reason === undefined ? "" : `. ${flow.reason}`}
            </p>
          </div>
        ))}
      </div>
      <p className="dim small">
        Direct connections: {report.bypass.counts.app} in the app, {report.bypass.counts.setup} during setup.
      </p>
      <pre className="snippet">{JSON.stringify(report, null, 2)}</pre>
    </>
  );
}

/** One address, long enough to need its own line and to wrap rather than overflow on a phone. */
function Readout({ label, value }: { label: string; value: string | undefined }): React.ReactElement {
  return (
    <div className="readout inset">
      <span className="label">{label}</span>
      <span className="value">{value ?? "not known"}</span>
    </div>
  );
}

function hostOf(origin: string): string | undefined {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host.length === 0 ? undefined : host;
  } catch {
    return undefined;
  }
}

function msOf(value: number | undefined): string {
  return value === undefined ? "not yet" : `${value} ms`;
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
