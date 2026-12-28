/**
 * The Routing Report for the agent tool, from a live run.
 *
 *   npm run nym:report
 *
 * It runs the same tools an agent has, first directly and then through the Nym mixnet, and records every request they
 * make. Then it tries to go round the mixnet on purpose, compares the two source addresses, and runs the real program
 * once each way while the operating system writes down who it connects to.
 *
 * Needs no wallet and no secret. To have a paid call in it, someone has to approve the agent's budget: with
 * NYM_APPROVAL_WAIT_MIN set it prints the link and waits that long. With `ask` it prints the link and does nothing
 * else, for a run nobody can watch. Never part of CI, because it depends on the live mixnet: a failure is as likely to
 * be Nym having a bad day as a fault here.
 */
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { assemble } from "../apps/mcp/src/assemble.ts";
import type { Agent, CallRequest } from "../apps/mcp/src/agent.ts";
import { parseSettings } from "../apps/mcp/src/settings.ts";
import { readVault } from "../apps/mcp/src/vault.ts";
import { INFO_PATH, SITE_REPORT_PATH, askSite } from "../packages/client/src/index.ts";
import { createBypassDetector } from "../packages/nym/src/detect.ts";
import { isNymError } from "../packages/nym/src/errors.ts";
import type { RoutedFlow } from "../packages/nym/src/fetch.ts";
import { openMixnet } from "../packages/nym/src/mixnet.ts";
import { refuseDirectConnections } from "../packages/nym/src/node-guard.ts";
import { buildRoutingReport, formatRoutingReport } from "../packages/nym/src/report.ts";
import { destinationOf } from "../packages/nym/src/routable.ts";
import { ECHO_SERVICES, classifyNymSource, readEchoAddress, truncate } from "../packages/nym/src/source-check.ts";

/** How often each tool is used each way. */
const ROUNDS = 5;
/** The listing whose seller is called. 1 is the hosted demo seller. */
const API = BigInt(process.env.NYM_REPORT_API ?? "1");
const REPORT = process.env.NYM_REPORT_PATH ?? "routing-report.json";
const WAIT_MIN = Number(process.env.NYM_APPROVAL_WAIT_MIN ?? "0");
const CLI = fileURLToPath(new URL("../apps/mcp/src/cli.ts", import.meta.url));

const say = (text: string): void => void process.stdout.write(`${text}\n`);
const home = process.env.NYM_REPORT_HOME ?? (await mkdtemp(join(tmpdir(), "nf-report-")));
const slowLink = process.env.NYM_SLOW_LINK === "true";
const settings = parseSettings(["--home", home, "--route", "nym", ...(slowLink ? ["--slow-link"] : [])], process.env);
const listing = await readVault(settings.vault, settings.rpcUrl).listing(API);
if (listing === undefined) throw new Error(`There is no API #${API}.`);
const seller = new URL(listing.endpoint).origin;
const HOSTS = { chain: new URL(settings.rpcUrl).host, list: new URL(settings.app).host, seller: new URL(seller).host };

/** What a request is for, going by where it goes. Nothing the agent sends falls outside these. */
function purposeOf(url: URL): string {
  if (url.host === HOSTS.chain) return "Read the chain (BSC Testnet)";
  if (url.host === HOSTS.list && url.pathname === SITE_REPORT_PATH) return "Get the list of confirmed sellers";
  if (url.host === HOSTS.seller && url.pathname === INFO_PATH) return "Read the seller's prices";
  if (url.host === HOSTS.seller && url.pathname === "/nf/whoami") return "Open the way to the seller";
  if (url.host === HOSTS.seller && url.pathname.startsWith("/nf/receipt/")) return "Fetch the seller's signed receipt";
  if (url.host === HOSTS.seller) return "Pay for an API call";
  return "Other";
}

/** Times each request to the end of its answer, which both ways are read to. */
function timed(send: typeof globalThis.fetch): { fetch: typeof globalThis.fetch; flows: RoutedFlow[] } {
  const flows: RoutedFlow[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "object" && "url" in input ? input.url : input);
    const flow = { destination: destinationOf(url), purpose: purposeOf(url), route: "nym" as const };
    const began = performance.now();
    const done = (ok: boolean): void => void flows.push({ ...flow, ms: Math.round(performance.now() - began), ok });
    try {
      const response = await send(input, init);
      const body = response.body === null ? null : await response.arrayBuffer();
      done(true);
      return new Response(body, response);
    } catch (error) {
      done(false);
      throw error;
    }
  }) as typeof globalThis.fetch;
  return { fetch, flows };
}

interface Timing {
  calls: number;
  failed: number;
  medianMs: number;
  slowestMs: number;
}

function timing(flows: readonly { ms: number; ok: boolean }[]): Timing {
  const times = flows.filter(({ ok }) => ok).map(({ ms }) => ms);
  times.sort((a, b) => a - b);
  const middle = times.length >> 1;
  const median = times.length % 2 === 1 ? times[middle] : ((times[middle - 1] ?? 0) + (times[middle] ?? 0)) / 2;
  return {
    calls: flows.length,
    failed: flows.length - times.length,
    medianMs: Math.round(median ?? 0),
    slowestMs: times.at(-1) ?? 0,
  };
}

/** Uses each tool, as an agent would, and says how long each took from question to answer. */
async function useTools(agent: Agent, example: CallRequest | undefined): Promise<Map<string, Timing>> {
  const tools: [string, () => Promise<unknown>][] = [
    ["list_apis", () => agent.listApis()],
    ["list_apis with a number", () => agent.describeApi(API)],
    // With nothing approved, neither has anything to ask for.
    ...(example === undefined
      ? []
      : ([
          ["status", () => agent.status()],
          ["call", () => agent.call(example)],
        ] as typeof tools)),
  ];
  const taken = new Map<string, Timing>();
  for (const [name, use] of tools) {
    const times: { ms: number; ok: boolean }[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const began = performance.now();
      const ok = await use().then(
        () => true,
        (error: unknown) => {
          say(`  ${name} failed: ${error instanceof Error ? error.message.slice(0, 200) : "no reason given"}`);
          return false;
        },
      );
      times.push({ ms: Math.round(performance.now() - began), ok });
    }
    taken.set(name, timing(times));
    say(`  ${name}: ${JSON.stringify(taken.get(name))}`);
  }
  return taken;
}

/** The seller's own first example call, once a budget has been approved for it. */
async function approvedCall(agent: Agent): Promise<CallRequest | undefined> {
  if (!(WAIT_MIN > 0)) return undefined;
  const example = (await askSite(seller))?.examples[0];
  if (example === undefined) return undefined;
  say(`Waiting up to ${WAIT_MIN} minutes for a budget:\n${/Link: .*\nCode: .*/.exec(await agent.connect())?.[0]}`);
  for (const until = Date.now() + WAIT_MIN * 60_000; Date.now() < until;) {
    if ((await agent.status().catch(() => "")).includes("approved until")) {
      const { method, path, headers, body } = example;
      // The gate looks for new sessions every few seconds.
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      return { api: API, method, path, headers, body, receipt: true };
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  say("Nobody approved it, so there is no paid call in this report.");
  return undefined;
}

/**
 * The program itself, watched from outside.
 *
 * `strace` lists the connections and name lookups of every thread, so this does not rest on anything in this repository
 * telling the truth about itself. The direct run is there to show that the check would see it.
 */
async function watchFromOutside(route: "direct" | "nym") {
  if (spawnSync("strace", ["-V"]).status !== 0) return undefined;
  const folder = await mkdtemp(join(tmpdir(), "nf-outside-"));
  const log = join(folder, "trace");
  const client = new Client({ name: "routing-report", version: "1.0.0" });
  const watch = ["-f", "-qq", "-s", "300", "-e", "trace=connect,sendto,sendmsg,sendmmsg", "-o", log];
  const run = [process.execPath, CLI, "--home", folder, "--route", route];
  await client.connect(
    new StdioClientTransport({ command: "strace", args: [...watch, ...run], env: { ...process.env } as never }),
  );
  let failed = 0;
  for (const args of [{}, { api: Number(API) }]) {
    for (let tries = 1; ; tries += 1) {
      const answer = await client.callTool({ name: "list_apis", arguments: args }, { timeout: 120_000 });
      if (answer.isError !== true) break;
      if (tries < 4) continue;
      failed += 1;
      break;
    }
  }
  await client.close();
  const trace = await readFile(log, "utf8");
  // A name goes to the resolver with its dots replaced by the length of what follows, so its first part is looked for.
  const lookedUp = Object.values(HOSTS).filter((host) => trace.includes(host.split(".")[0] as string));
  const connected = new Set(
    [...trace.matchAll(/sin6?_port=htons\((\d+)\).*?(?:inet_addr\("|inet_pton\(AF_INET6, ")([^"]+)/g)]
      .filter(([, port, address]) => port !== "53" && port !== "0" && !/^(127\.|::1$|::$)/.test(address ?? ""))
      .map(([, port, address]) => `${address} ${port}`),
  );
  return { toolsAnswered: 2 - failed, hostsLookedUp: lookedUp, addressesConnectedTo: connected.size };
}

async function main(): Promise<number> {
  say(`The agent tool, directly. Seller ${seller}, listing ${API}.`);
  const direct = timed(globalThis.fetch);
  const example = await approvedCall(assemble(settings));
  const directTools = await useTools(assemble(settings, { fetch: direct.fetch }), example);
  const echoes = await Promise.all(ECHO_SERVICES.map((service) => readEchoAddress(globalThis.fetch, service)));
  const at = echoes.findIndex((address) => address !== undefined);
  const [echo, directAddress] = [ECHO_SERVICES[at], echoes[at]];

  say("\nThe agent tool, through the mixnet.");
  const detector = createBypassDetector();
  detector.enterAppPhase();
  const guard = refuseDirectConnections();
  const mixnet = openMixnet({ checkHost: new URL(settings.rpcUrl).hostname, slowLink });
  const routed = timed(mixnet.fetch);
  // Builds the tunnel, so that no tool's time has that in it. Tried again as an agent would.
  let routedAddress: string | undefined;
  for (let tries = 0; tries < 4 && echo !== undefined && routedAddress === undefined; tries += 1) {
    routedAddress = await readEchoAddress(mixnet.fetch, echo);
  }
  const { setupMs, connections } = await mixnet.inspect();
  say(`  tunnel ready in ${setupMs ?? "?"} ms`);
  const routedTools = await useTools(assemble(settings, { fetch: routed.fetch, open: mixnet.open }), example);
  const seen = await mixnet
    .fetch(`${seller}/nf/whoami`)
    .then(async (answer) => ((await answer.json()) as { truncated?: string }).truncated)
    .catch(() => undefined);
  const bypass = detector.check();
  const triedBefore = guard.refused();

  say("\nGoing round the mixnet on purpose.");
  const outcome = await fetch(`${seller}/nf/whoami`).then(
    () => "went through",
    (error: Error) => (isNymError(error.cause, "bypass_detected") ? "refused" : "failed for another reason"),
  );
  say(`  a direct request to the seller: ${outcome}`);
  guard.remove();
  detector.stop();
  const role = routedAddress === undefined ? "unknown" : await classifyNymSource(globalThis.fetch, routedAddress);
  mixnet.close();

  say("\nThe program from outside.");
  const outside = { direct: await watchFromOutside("direct"), nym: await watchFromOutside("nym") };
  say(`  ${JSON.stringify(outside)}`);

  const [directSource, routedSource] = [truncate(directAddress), truncate(routedAddress)];
  const base = buildRoutingReport({
    routed: routed.flows,
    declaredDirect: [
      {
        destination: "Nym's directory and an entry gateway",
        reason:
          "Nym's own client builds the mixnet connection with these. They see this machine's address, not what is sent",
        calls: connections.length,
      },
    ],
    sourceAddress: {
      ...(echo === undefined ? {} : { service: echo }),
      routedSourceDiffersFromDirect: routedAddress !== undefined && routedAddress !== directAddress,
      routedSourceRole: role,
      ...(directSource === undefined ? {} : { directSource }),
      ...(routedSource === undefined ? {} : { routedSource }),
    },
    bypass: { ...bypass, counts: { setup: connections.length, app: bypass.counts.app } },
    coverTraffic: slowLink ? "reduced" : "full",
    ...(setupMs === undefined ? {} : { tunnelSetupMs: setupMs }),
  });

  const purposes = [...new Set(routed.flows.map(({ purpose }) => purpose as string))];
  const requests = purposes.flatMap((purpose) => {
    const of = (flows: RoutedFlow[]): RoutedFlow[] => flows.filter((flow) => flow.purpose === purpose);
    const before = of(direct.flows);
    return before.length === 0 ? [] : [{ request: purpose, direct: timing(before), nym: timing(of(routed.flows)) }];
  });
  const tools = [...routedTools].map(([tool, nym]) => ({ tool, direct: directTools.get(tool) as Timing, nym }));
  // Nothing else was reached, nothing tried to leave directly until it was made to, and that was stopped.
  const nothingRound =
    outcome === "refused" &&
    triedBefore.length === 0 &&
    !purposes.includes("Other") &&
    (outside.nym === undefined || (outside.nym.hostsLookedUp.length === 0 && outside.nym.toolsAnswered === 2)) &&
    (outside.direct === undefined || outside.direct.hostsLookedUp.length === Object.keys(HOSTS).length);
  const worked = [...routedTools.values()].every(({ calls, failed }) => failed < calls);
  const report = {
    ...base,
    pass: base.pass && nothingRound && worked,
    latency: { tunnelSetupMs: base.latency.tunnelSetupMs, requests, tools },
    bypassAttempt: { destination: `${HOSTS.seller}:443`, outcome, refusedBeforeIt: triedBefore.length },
    fromOutside: outside,
    sellerSaw: seen,
    paidCall: example !== undefined,
  };
  await writeFile(REPORT, `${JSON.stringify(report, null, 2)}\n`);

  say(`\n${formatRoutingReport({ ...base, pass: report.pass, latency: { tunnelSetupMs: setupMs ?? 0 } })}\n`);
  const row = (name: string, a: Timing, b: Timing): string =>
    `  ${name.padEnd(34)} ${`${a.medianMs} ms`.padStart(9)} ${`${b.medianMs} ms`.padStart(9)}`;
  say(`Median time, directly and through the mixnet`);
  for (const { request, direct: a, nym: b } of requests) say(row(request, a, b));
  for (const { tool, direct: a, nym: b } of tools) say(row(tool, a, b));
  say(`\nWritten to ${REPORT}`);
  return report.pass ? 0 : 1;
}

async function ask(): Promise<number> {
  say(await assemble(settings).connect());
  return 0;
}

process.exit(
  await (process.argv[2] === "ask" ? ask() : main()).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "the report could not be made"}\n`);
    return 1;
  }),
);
