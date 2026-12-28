import { GATE_ERROR_HELP, askSite, createNullFetchClient, isGateErrorCode, unitsCharged } from "@nullfetch/client";
import type { CallExample } from "@nullfetch/client";
// Imported file by file rather than through `@nullfetch/nym`, whose index re-exports the Node
// bypass detector: that pulls `node:diagnostics_channel` into a browser bundle. Types are safe to
// take from anywhere, because they erase.
import { buildRoutingReport } from "../../../../packages/nym/src/report.ts";
import {
  ECHO_SERVICES,
  EXIT_SET_URL,
  classifyNymSource,
  readEchoAddress,
  truncate,
} from "../../../../packages/nym/src/source-check.ts";
import { assertRoutable, destinationOf } from "../../../../packages/nym/src/routable.ts";
import { openRoute } from "../../../../packages/nym/src/route.ts";
import type { DirectConnection } from "../../../../packages/nym/src/detect.ts";
import type { RoutedFlow } from "../../../../packages/nym/src/fetch.ts";
import { isNymError } from "../../../../packages/nym/src/errors.ts";
import type { CoverTraffic, RoutingReport } from "../../../../packages/nym/src/report.ts";
import type { SourceCheck } from "../../../../packages/nym/src/source-check.ts";
import type { Address } from "viem";

/**
 * What the console does, with no React in it.
 *
 * Everything here takes its fetches as arguments, so the page's behaviour is testable without a
 * mixnet, a seller or a browser. The rule the whole page exists to demonstrate is enforced in one
 * place: in Nym mode the routed fetch is the only fetch, and if the tunnel is not up the call
 * fails rather than falling back.
 */
export type Route = "nym" | "direct";

export interface CallResult {
  ok: boolean;
  /** The block number the seller's upstream returned, when the call was served. */
  blockNumber?: bigint;
  status?: number;
  ms: number;
  /** The gate's own code, when it refused. */
  code?: string;
  message?: string;
  /** The tunnel was up and no answer came through it, so nothing was signed or paid for. */
  unreached?: true;
  /** Which of the seller's own examples was sent. */
  sent?: Pick<CallExample, "description" | "method" | "path">;
  /** What it cost, in prices per call, by the seller's own answer. */
  units?: number;
  /** The start of what the API answered, when it is text and not a block number. */
  answer?: string;
}

export interface CallOptions {
  session: string;
  origin: string;
  chainId: number;
  vault: Address;
  route: Route;
  fetchImpl: typeof globalThis.fetch;
  /** Told where the call has got to, because the first part can take most of a minute. */
  onStage?: (stage: CallStage) => void;
  now?: () => number;
}

/** Finding the seller is free and is repeated when it fails. Sending is paid for, and is not. */
export type CallStage = "finding" | "sending";

/** How much of an answer is shown. It is there to be recognised, not read. */
const MOST_ANSWER = 600;

/** What a direct attempt would ask for. It is always refused, and would have been free if it ever were not. */
const REFUSED_CALL: Pick<CallExample, "method" | "path" | "headers" | "body"> = { method: "GET", path: "/nf/info" };

/**
 * One of the seller's own example calls, signed and sent through the gate.
 *
 * The seller says what it sells, so this works at any of them: the page knows no API of its own. The cheapest example
 * is the one, because this is a test and somebody pays for it.
 *
 * The client is built per call rather than kept, because the session string can change between
 * calls and nothing in this page holds it any longer than it has to.
 */
export async function sendTestCall(options: CallOptions): Promise<CallResult> {
  const now = options.now ?? (() => Date.now());
  let started = now();

  const client = createNullFetchClient({
    session: options.session,
    origin: options.origin,
    chainId: options.chainId,
    vault: options.vault,
    fetch: options.fetchImpl,
    routed: options.route === "nym",
  });

  try {
    let call = REFUSED_CALL;
    let sent: CallResult["sent"];
    if (options.route === "nym") {
      assertRoutable(options.origin);
      options.onStage?.("finding");
      await openRoute(options.fetchImpl, options.origin);
      const info = await askSite(client.origin, { fetch: options.fetchImpl });
      const example = info?.examples.toSorted((one, other) => one.units - other.units)[0];
      if (example === undefined) return { ok: false, ms: now() - started, message: nothingToSend(info !== undefined) };
      call = example;
      sent = { description: example.description, method: example.method, path: example.path };
    }
    options.onStage?.("sending");
    started = now();
    const response = await client.fetch(call.path, {
      method: call.method,
      ...(call.headers === undefined ? {} : { headers: call.headers }),
      ...(call.body === undefined ? {} : { body: call.body }),
    });
    const ms = now() - started;
    const text = await response.text().catch(() => "");
    const units = unitsCharged(response, new URL(call.path, client.origin).pathname);
    const about = { status: response.status, ms, ...(sent && { sent }), ...(units !== undefined && { units }) };

    if (!response.ok) return { ok: false, ...about, ...gateError(response.status, parsed(text)) };

    const result = (parsed(text) as { result?: unknown } | null | undefined)?.result;
    if (call.body?.includes("eth_blockNumber") && typeof result === "string" && /^0x[0-9a-fA-F]+$/.test(result)) {
      return { ok: true, ...about, blockNumber: BigInt(result) };
    }
    const readable = /json|text|xml/i.test(response.headers.get("content-type") ?? "");
    return { ok: true, ...about, ...(readable && text !== "" && { answer: shortened(text) }) };
  } catch (error) {
    const failed: CallResult = { ok: false, ms: now() - started, message: callFailure(error, options.route) };
    if (isNymError(error, "seller_not_reached")) failed.unreached = true;
    return failed;
  }
}

function nothingToSend(isGate: boolean): string {
  return isGate
    ? "This seller has published no example call, so there is nothing to test with. Nothing was sent or charged."
    : "This address did not say what it sells. Try again, and if it goes on, it may not be a NullFetch seller. Nothing was sent or charged.";
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function shortened(text: string): string {
  return text.length <= MOST_ANSWER ? text : `${text.slice(0, MOST_ANSWER).replace(/\p{Cs}$/u, "")}…`;
}

/**
 * The gate's refusals in words, with what to do next.
 *
 * These are the ones a caller actually meets. Anything else keeps the status, because inventing a
 * friendly sentence for an unknown code would hide what happened.
 */
export function gateError(status: number, body: unknown): { code?: string; message: string } {
  const code = (body as { error?: unknown } | undefined)?.error;
  const known = isGateErrorCode(code) ? code : undefined;

  const base = known !== undefined ? GATE_ERROR_HELP[known] : undefined;
  const result: { code?: string; message: string } = {
    message: base ?? `The seller answered ${status}.`,
  };
  // The raw code is carried through even when it is not one of the gate's own, so a seller running
  // something else is debuggable from the page rather than only from the status. React renders it
  // as text, so there is nothing to escape.
  if (typeof code === "string" && code.length > 0) result.code = code;
  return result;
}

/** A transport failure, which in Nym mode means the tunnel, not the seller. */
export function callFailure(error: unknown, route: Route): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/must only be reached through the tunnel/i.test(message)) {
    return "This page refused to send that directly. The console can only reach the seller through the mixnet, which is what makes the comparison below worth anything.";
  }
  if (/Content Security Policy|Refused to connect|violates the following/i.test(message)) {
    return "This page's security policy refused the connection. That is the point of it: the console cannot reach the seller directly, only through the mixnet.";
  }
  if (route === "nym" && /^The routed (request|call)\b/.test(message)) {
    return `${message} The seller may still have received it and charged for it, so look at what this app has spent on the buyer page before you send it again.`;
  }
  if (route === "nym" && /tunnel/i.test(message)) {
    return `${message} In Nym mode a call is never retried directly, so nothing was sent.`;
  }
  if (/timed out|timeout/i.test(message)) {
    return "The call timed out. A first routed request can take several seconds; the seller may also be down.";
  }
  return message;
}

/**
 * The comparison the page is for: your own address against the one the seller saw.
 *
 * The direct leg asks an echo service, which answers with the address this browser is calling
 * from. The routed leg asks the seller's own `/nf/whoami` through the tunnel, so the second
 * address is not an inference about what the seller can see, it is what the seller says it saw.
 *
 * The full addresses come back for the page to show the person their own address and the exit's.
 * Only the truncated pair goes into `check`, which is the half that reaches the report.
 */
export interface SourceComparison {
  check: SourceCheck;
  /** Full, for display on this page only. Never put in a report. */
  yourAddress?: string;
  sellerSaw?: string;
  directMs?: number;
  routedMs?: number;
  /**
   * Direct requests this comparison sent, counted at the fetch rather than guessed.
   *
   * The comparison is the one part of the console that goes direct on purpose: asking an echo
   * service what address it sees is the control the routed answer is compared against, and it is
   * worthless through the tunnel. The page says the number out loud rather than reporting
   * "0 direct" while these are in flight. More than one echo service can be tried, and the exit
   * set is fetched as well, so the count is kept by the counter, not inferred from the result.
   */
  directCalls: number;
  /** Nothing got through the tunnel at all, so it is not one to keep. */
  unreached?: boolean;
}

export interface CompareOptions {
  directFetch: typeof globalThis.fetch;
  routedFetch: typeof globalThis.fetch;
  /** The seller's origin. `/nf/whoami` is ungated, so this works before any session is paid for. */
  sellerOrigin: string;
  services?: readonly string[];
  exitSetUrl?: string;
  /** Nym's full node set, for an address published but not advertised as an exit gateway. */
  nodeSetUrl?: string;
  now?: () => number;
}

/**
 * What to say when one half or both are missing. They fail for different reasons, so naming only one of them sends a
 * person looking in the wrong place.
 */
function missingHalf(own: boolean, seller: boolean): string {
  if (!own && !seller) {
    return "Neither answered: not the services that say what your own address is, and not the seller through the tunnel. Either your connection dropped, or the tunnel is using all of its upload.";
  }
  if (!seller) {
    return "The seller did not answer /nf/whoami through the tunnel, so there is nothing to compare your address with.";
  }
  return 'The seller answered, but no service answered with your own address, so there is nothing to compare. The tunnel may be using all of your upload: if "My connection is slow" was off, reload the page and turn it on before connecting. An ad or tracker blocker can also cause this.';
}

export async function compareSourceAddress(options: CompareOptions): Promise<SourceComparison> {
  const now = options.now ?? (() => Date.now());
  const services = options.services ?? ECHO_SERVICES;

  let directCalls = 0;
  const directFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    directCalls += 1;
    return options.directFetch(input as RequestInfo, init);
  }) as typeof globalThis.fetch;

  let service: string | undefined;
  let yourAddress: string | undefined;
  let directMs: number | undefined;
  for (const candidate of services) {
    const started = now();
    const answer = await readEchoAddress(directFetch, candidate);
    if (answer === undefined) continue;
    service = candidate;
    yourAddress = answer;
    directMs = now() - started;
    break;
  }

  // The first request to a host is slow and may fail, so it is not the one that is timed or relied on.
  const reached = await openRoute(options.routedFetch, options.sellerOrigin).then(
    () => true,
    () => false,
  );
  const routedStarted = now();
  const sellerSaw = reached ? await askSeller(options.routedFetch, options.sellerOrigin) : undefined;
  const routedMs = sellerSaw === undefined ? undefined : now() - routedStarted;

  if (yourAddress === undefined || sellerSaw === undefined) {
    const check: SourceCheck = {
      routedSourceDiffersFromDirect: false,
      routedSourceRole: "unknown",
      note: missingHalf(yourAddress !== undefined, sellerSaw !== undefined),
    };
    const partial: SourceComparison = { check, directCalls };
    if (!reached) partial.unreached = true;
    if (yourAddress !== undefined) partial.yourAddress = yourAddress;
    if (sellerSaw !== undefined) partial.sellerSaw = sellerSaw;
    if (directMs !== undefined) partial.directMs = directMs;
    if (routedMs !== undefined) partial.routedMs = routedMs;
    return partial;
  }

  const check: SourceCheck = {
    routedSourceDiffersFromDirect: yourAddress !== sellerSaw,
    routedSourceRole: await classifyNymSource(directFetch, sellerSaw, {
      ...(options.exitSetUrl === undefined ? {} : { exitSetUrl: options.exitSetUrl }),
      ...(options.nodeSetUrl === undefined ? {} : { nodeSetUrl: options.nodeSetUrl }),
    }),
  };
  if (service !== undefined) check.service = service;
  const yourShort = truncate(yourAddress);
  const sellerShort = truncate(sellerSaw);
  if (yourShort !== undefined) check.directSource = yourShort;
  if (sellerShort !== undefined) check.routedSource = sellerShort;

  const comparison: SourceComparison = { check, yourAddress, sellerSaw, directCalls };
  if (directMs !== undefined) comparison.directMs = directMs;
  if (routedMs !== undefined) comparison.routedMs = routedMs;
  return comparison;
}

/**
 * The seller's own view of where the request came from.
 *
 * `source` is what the seller saw and is handed straight back to the caller, who already knows it.
 * A seller that answers only with `truncated` is accepted too, because the demo seller keeps
 * nothing and a different seller may choose to return less.
 */
async function askSeller(fetchFn: typeof globalThis.fetch, origin: string): Promise<string | undefined> {
  let base: string;
  try {
    base = new URL(origin).origin;
  } catch {
    return undefined;
  }
  try {
    const response = await fetchFn(`${base}/nf/whoami`, { headers: { accept: "application/json" } });
    if (!response.ok) return undefined;
    const payload = (await response.json()) as { source?: unknown; truncated?: unknown };
    if (typeof payload.source === "string" && payload.source.length > 0 && payload.source.length <= 64) {
      return payload.source;
    }
    if (typeof payload.truncated === "string" && payload.truncated.length > 0) return payload.truncated;
    return undefined;
  } catch {
    return undefined;
  }
}

/** What the page says about the comparison, in one sentence a person can read. */
export function comparisonSentence(source: SourceCheck): string {
  if (source.directSource === undefined || source.routedSource === undefined) {
    return source.note ?? "The comparison could not be made.";
  }
  if (!source.routedSourceDiffersFromDirect) {
    return "Both addresses are the same. Nothing was hidden: the seller saw the address you are calling from.";
  }
  // Each finding gets its own clause. A published node that Nym was not advertising as an exit at
  // the time still shows a Nym node relayed the call, and saying nothing there would read as the
  // weakest case.
  const exit = {
    "active-exit-gateway": " and that address is a Nym exit gateway",
    "published-node": " and that address is a published Nym node, though not one listed as an exit gateway",
    "not-published": ", but that address is in none of Nym's published lists, so this does not show Nym carried it",
    unknown: ", though Nym's published lists could not be read to confirm the address belongs to them",
  }[source.routedSourceRole];
  return `Different addresses: the seller cannot see where you are calling from${exit}.`;
}

/**
 * A direct attempt the leak guard refused.
 *
 * The guard records hosts, not intent, and the two cases are not the same thing. Pressing Direct
 * and being refused is the page working as designed; the same refusal with nobody asking for it
 * means something in the page tried to reach the seller on its own, and that fails the report.
 */
export interface DirectRefusal {
  host: string;
  deliberate: boolean;
}

/**
 * Splits the guard's blocked hosts into the ones the person asked for and the rest.
 *
 * The first attempts recorded for a host are matched against the number the page counted itself,
 * in order, and anything past that count is a bypass. The page is the only thing that knows which
 * refusals it asked for, so the tally has to come from there.
 */
export function classifyRefusals(
  blockedHosts: readonly string[],
  deliberateByHost: ReadonlyMap<string, number>,
): DirectRefusal[] {
  const remaining = new Map(deliberateByHost);
  return blockedHosts.map((host) => {
    const left = remaining.get(host) ?? 0;
    if (left > 0) {
      remaining.set(host, left - 1);
      return { host, deliberate: true };
    }
    return { host, deliberate: false };
  });
}

/**
 * The line the research asked to be put in front of the person, not only in a test.
 *
 * Counts, on every run, whether anything went direct. Refusals are counted separately from sent
 * requests, because a refused attempt is not traffic: nothing left the machine.
 */
export function routingLine(
  flows: readonly RoutedFlow[],
  refusals: readonly DirectRefusal[],
  /** Direct requests sent on purpose, which the comparison counts as it makes them. */
  declaredDirect = 0,
): string {
  const total = flows.length;
  const routed = flows.filter((flow) => flow.ok).length;
  if (total === 0 && refusals.length === 0 && declaredDirect === 0) return "No requests sent yet.";
  // The comparison's own echo calls are direct by design, and saying "0 direct" while they are in
  // the report's declared-direct list would be the page contradicting its own evidence.
  const direct = declaredDirect === 0 ? "0 direct" : `${declaredDirect} direct on purpose, as the comparison's control`;
  const head =
    total === 0
      ? `No paid requests have left this page through the mixnet${declaredDirect === 0 ? "." : `, and ${direct}.`}`
      : `${routed} of ${total} request${total === 1 ? "" : "s"} got an answer through the mixnet, ${direct}.`;
  if (refusals.length === 0) return head;
  const leaks = refusals.filter((refusal) => !refusal.deliberate).length;
  const tail =
    leaks === 0
      ? `${refusals.length} direct attempt${refusals.length === 1 ? " was" : "s were"} refused.`
      : `${refusals.length} direct attempt${refusals.length === 1 ? " was" : "s were"} refused, ${leaks} of which nobody asked for.`;
  return `${head} ${tail}`;
}

/**
 * Why a report did not pass, in the words of the check that failed.
 *
 * A report fails on three different things and the page said "read the bypass list" for all of
 * them, which sends a reader to a list that passed. The commonest failure is no source comparison
 * at all, and that is not a leak, it is a check nobody ran yet.
 */
export function reportVerdict(report: RoutingReport): string {
  if (report.pass) {
    // A pass where the exit set could not be read is still a pass, by design, but it is not every
    // check passing: the lookup that turns "the two addresses differ" into "the seller saw a Nym
    // exit" never ran. This is the sentence a reader takes away, so it has to say which it was.
    if (report.sourceAddress.routedSourceRole === "unknown") {
      return (
        "Every check that could run passed. Nym's published lists could not be read this run, " +
        "so the seller saw a different address from yours, but whether it belongs to Nym is unconfirmed."
      );
    }
    if (report.sourceAddress.routedSourceRole === "published-node") {
      return (
        "Every check in this report passed. The address the seller saw is a published Nym node, " +
        "though not one in the active exit-gateway list at the time of the run."
      );
    }
    return "Every check in this report passed.";
  }
  const reasons: string[] = [];
  if (!report.bypass.pass) {
    const count = report.bypass.bypasses.length;
    reasons.push(`${count} direct connection${count === 1 ? "" : "s"} that nobody declared`);
  }
  const source = report.sourceAddress;
  if (source.note !== undefined) reasons.push(source.note);
  else if (!source.routedSourceDiffersFromDirect) {
    reasons.push("your address and the address the seller saw were the same");
  } else if (source.routedSourceRole === "not-published") {
    reasons.push("the address the seller saw is in neither of Nym's published lists");
  }
  if (reasons.length === 0) return "This report did not pass.";
  return ["This report did not pass.", ...reasons.map(sentence)].join(" ");
}

/** A reason as its own sentence, so a fragment and a whole note read the same way after it. */
function sentence(text: string): string {
  const trimmed = text.trim();
  const capitalized = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

/**
 * The page's report.
 *
 * The bypass half is built from the leak guard rather than from the Node detector, which listens
 * on a diagnostics channel that does not exist in a browser. The guard refuses rather than
 * observes, so a refusal is not a connection: it goes in as a direct flow with zero calls and a
 * reason, and only a refusal nobody asked for counts as a bypass and fails the report.
 */
export function buildPageReport(options: {
  flows: readonly RoutedFlow[];
  refusals: readonly DirectRefusal[];
  source: SourceCheck;
  tunnelSetupMs?: number;
  directEchoMs?: number;
  echoService?: string;
  /** True when the comparison fetched Nym's exit set, which is a direct request of its own. */
  exitSetFetched?: boolean;
  coverTraffic?: CoverTraffic;
  now?: () => Date;
}): RoutingReport {
  // No `reason` key at all, which is what marks a connection as a bypass. Under
  // `exactOptionalPropertyTypes` it has to be absent, not present and undefined.
  const bypasses: DirectConnection[] = options.refusals
    .filter((refusal) => !refusal.deliberate)
    .map((refusal) => ({ host: refusal.host, phase: "app" }));

  const declaredDirect: { destination: string; reason: string; calls: number; medianMs?: number }[] = [];
  if (options.echoService !== undefined) {
    const entry: { destination: string; reason: string; calls: number; medianMs?: number } = {
      destination: destinationOf(options.echoService),
      reason: "the direct leg of the source-address comparison, which is the point of the check",
      calls: 1,
    };
    if (options.directEchoMs !== undefined) entry.medianMs = options.directEchoMs;
    declaredDirect.push(entry);
  }
  if (options.exitSetFetched === true) {
    // Checking whether the address the seller saw belongs to a Nym exit means asking Nym's own
    // validator API, directly. It is listed because the report accounts for every direct request,
    // not only the ones that are interesting.
    declaredDirect.push({
      destination: destinationOf(EXIT_SET_URL),
      reason: "the exit set, read to check whether the address the seller saw is a known Nym exit",
      calls: 1,
    });
  }
  for (const host of new Set(options.refusals.filter((refusal) => refusal.deliberate).map((item) => item.host))) {
    declaredDirect.push({
      destination: destinationOf(`https://${host}`),
      reason: "a direct call chosen in the console; the leak guard refused it and nothing was sent",
      calls: 0,
    });
  }

  return buildRoutingReport({
    ...(options.coverTraffic === undefined ? {} : { coverTraffic: options.coverTraffic }),
    routed: options.flows,
    declaredDirect,
    sourceAddress: options.source,
    bypass: { pass: bypasses.length === 0, bypasses, counts: { setup: 0, app: bypasses.length } },
    ...(options.tunnelSetupMs === undefined ? {} : { tunnelSetupMs: options.tunnelSetupMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}
