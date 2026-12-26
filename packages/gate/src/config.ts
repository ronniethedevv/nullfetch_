import { isAddress } from "viem";
import type { Address } from "viem";
import { readDescription } from "./description.ts";
import type { ApiDescription } from "./description.ts";
import { GateStartupError } from "./errors.ts";
import type { GateOptions } from "./gate.ts";
import { parseRoutes } from "./routes.ts";
import { createUpstream } from "./upstream.ts";

/**
 * A running gate's configuration, all of it from the environment.
 *
 * Every fault here is a startup failure. A seller that starts with a missing setting and silently
 * serves nothing, or serves without metering, is worse than one that will not start: the first
 * looks like an outage with no cause and the second gives the API away.
 *
 * Secrets are read from the environment and never logged, never echoed by an endpoint, and never
 * passed on a command line, which is world-readable in `/proc`.
 */
export interface SellerConfig {
  chainId: number;
  apiId: bigint;
  publicOrigin: string;
  rpcUrl: string;
  deploymentPath: string;
  statePath: string;
  port: number;
  host: string;
  trustedHops: number;
  trustedHeader?: string;
  settleIntervalMs: number;
  settleThreshold: bigint;
  settlerKey: `0x${string}`;
  transportSecret: string;
  /** Present when the seller also takes ordinary x402 payments. */
  x402?: X402Config;
}

export interface X402Config {
  /** Where the payments go. The settler's own address when absent. */
  payTo?: Address;
  /** The least a call paid for this way costs, in token base units. */
  minimum: bigint;
}

/** The part that depends on which API is behind the gate. */
export type UpstreamConfig = Pick<
  GateOptions,
  "upstreamUrl" | "forward" | "upstreamHeaders" | "routes" | "chargeErrors" | "identifyBuyer" | "rewriteLinks"
> & {
  maxBodyBytes?: number;
  /** What the API does and how it is called, in the seller's words. This and the next are shown at `/nf/info`. */
  about?: ApiDescription;
  /** Where buyers can read more. */
  docsUrl?: string;
};

export type GateConfig = SellerConfig & UpstreamConfig;

export type Env = Record<string, string | undefined>;

/** The settings for a gate in front of any HTTP API. */
export function loadGateConfig(env: Env): GateConfig {
  const config: GateConfig = {
    ...loadSellerConfig(env),
    upstreamUrl: urlSetting(env, "NF_UPSTREAM_URL"),
    routes: routes(env, "NF_ROUTES"),
    upstreamHeaders: headers(env, "NF_UPSTREAM_HEADERS"),
    chargeErrors: flag(env, "NF_CHARGE_ERRORS", false),
    identifyBuyer: flag(env, "NF_IDENTIFY_BUYER", false),
    rewriteLinks: flag(env, "NF_REWRITE_LINKS", true),
  };
  if ((env.NF_DOCS_URL?.trim() ?? "") !== "") config.docsUrl = urlSetting(env, "NF_DOCS_URL");
  const maxBodyBytes = integer(env, "NF_MAX_BODY_BYTES", 0);
  if (maxBodyBytes > 0) config.maxBodyBytes = maxBodyBytes;

  // The gate builds both of these again. Built here as well so that a mistyped route is reported at
  // once, and not after every session has been read from the chain.
  const table = parseRoutes(config.routes);
  const about = env.NF_DESCRIPTION?.trim() ?? "";
  if (about !== "") config.about = readDescription(about, table);
  createUpstream({
    upstreamUrl: config.upstreamUrl,
    publicOrigin: config.publicOrigin,
    forward: "path",
    headers: config.upstreamHeaders ?? {},
  });
  return config;
}

/** The settings every seller has, whatever the gate forwards to. */
export function loadSellerConfig(env: Env): SellerConfig {
  const config: SellerConfig = {
    chainId: integer(env, "NF_CHAIN_ID", 97),
    apiId: positiveBigint(env, "NF_API_ID"),
    publicOrigin: origin(env, "NF_PUBLIC_ORIGIN"),
    rpcUrl: urlSetting(env, "BNB_SMART_CHAIN_TESTNET_RPC_URL"),
    deploymentPath: env.NF_DEPLOYMENT_PATH ?? "deployments.json",
    statePath: env.NF_STATE_PATH ?? ".nullfetch/gate-state.json",
    // NF_PORT first, then PORT, which most hosts inject and do not let you rename. Without the
    // fallback a container listens on 8787 while its host routes to $PORT, and every request to
    // the deployed seller fails with nothing in the logs to say why.
    port: integer(env, env.NF_PORT !== undefined ? "NF_PORT" : "PORT", 8787),
    // 127.0.0.1 so a local run is not exposed to the network by accident. A container has to set
    // 0.0.0.0, or its host cannot reach it; the deploy files in this repo do.
    host: env.NF_HOST ?? "127.0.0.1",
    // 0 by default: with no proxy in front, the socket address is the caller's. A wrong non-zero
    // default would make `/nf/whoami` trust a header the caller can write.
    trustedHops: integer(env, "NF_TRUSTED_PROXY_HOPS", 0),
    settleIntervalMs: integer(env, "NF_SETTLE_INTERVAL_MS", 120_000),
    settleThreshold: bigintOr(env, "NF_SETTLE_THRESHOLD", 0n),
    settlerKey: privateKey(env, "SETTLER_PRIVATE_KEY"),
    transportSecret: secret(env, "TRANSPORT_KEY_DERIVATION_SECRET", 64),
  };

  const header = env.NF_TRUSTED_ADDRESS_HEADER?.trim().toLowerCase();
  if (header !== undefined && header.length > 0) config.trustedHeader = header;

  if (flag(env, "NF_X402", false)) {
    config.x402 = { minimum: bigintOr(env, "NF_X402_MIN", 0n) };
    const payTo = env.NF_X402_PAY_TO?.trim() ?? "";
    if (payTo !== "") config.x402.payTo = address(payTo, "NF_X402_PAY_TO");
  }

  return config;
}

/** Money sent to a mistyped address is gone, so a checksum that does not match is refused. */
function address(raw: string, name: string): Address {
  if (!isAddress(raw) || /^0x0{40}$/.test(raw)) throw new GateStartupError(`${name} is not an address, or has a typo.`);
  return raw;
}

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (value === undefined || value.length === 0) {
    throw new GateStartupError(`${name} is not set. The gate needs it to start.`);
  }
  return value;
}

function integer(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw.length === 0) return fallback;
  if (!/^\d+$/.test(raw)) throw new GateStartupError(`${name} must be a whole number.`);
  return Number.parseInt(raw, 10);
}

/** Anything but the two words is refused: `NF_CHARGE_ERRORS=no` read as on would charge buyers. */
function flag(env: Env, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (raw === undefined || raw.length === 0) return fallback;
  if (raw !== "true" && raw !== "false") throw new GateStartupError(`${name} must be true or false.`);
  return raw === "true";
}

function bigintOr(env: Env, name: string, fallback: bigint): bigint {
  const raw = env[name]?.trim();
  if (raw === undefined || raw.length === 0) return fallback;
  if (!/^\d+$/.test(raw)) throw new GateStartupError(`${name} must be a whole number of token base units.`);
  return BigInt(raw);
}

function positiveBigint(env: Env, name: string): bigint {
  const raw = required(env, name);
  if (!/^\d+$/.test(raw)) throw new GateStartupError(`${name} must be a whole number.`);
  const value = BigInt(raw);
  if (value === 0n) throw new GateStartupError(`${name} must not be zero.`);
  return value;
}

/**
 * What is for sale, separated by commas: `GET /v1/*, POST /v1/search x5`.
 *
 * Required, where the gate's own option is not. The gate forwards whatever path it is asked for and
 * adds the seller's key to it, so leaving this out would put every route that key can reach on
 * sale, and a seller would have no reason to notice.
 */
function routes(env: Env, name: string): string[] {
  const raw = env[name]?.trim();
  if (raw === undefined || raw.length === 0) {
    throw new GateStartupError(
      `${name} is not set. List what buyers may call, such as "GET /v1/*, POST /v1/search x5", or "* /*" to sell every route the API has.`,
    );
  }
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** A JSON object of header names and values. The errors never quote it: it holds the seller's key. */
function headers(env: Env, name: string): Record<string, string> {
  const raw = env[name]?.trim();
  if (raw === undefined || raw.length === 0) return {};
  const problem = `${name} must be a JSON object of header names and text values, such as {"x-api-key":"..."}.`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GateStartupError(problem);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new GateStartupError(problem);
  if (Object.values(parsed).some((value) => typeof value !== "string")) throw new GateStartupError(problem);
  return parsed as Record<string, string>;
}

export function urlSetting(env: Env, name: string): string {
  const raw = required(env, name);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new GateStartupError(`${name} is not a URL.`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new GateStartupError(`${name} must be an http or https URL.`);
  }
  return raw;
}

/** The origin the client signs. It has to match byte for byte, so it is checked at startup. */
function origin(env: Env, name: string): string {
  const raw = required(env, name);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new GateStartupError(`${name} is not a URL.`);
  }
  if (parsed.origin !== raw) {
    throw new GateStartupError(`${name} must be a bare origin, as the signature carries it: ${parsed.origin}`);
  }
  return raw;
}

/** Never echoed, never logged. The error says the name only, never any part of the value. */
function privateKey(env: Env, name: string): `0x${string}` {
  const raw = required(env, name);
  if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) {
    throw new GateStartupError(`${name} must be a 32-byte hex private key beginning 0x.`);
  }
  return raw as `0x${string}`;
}

function secret(env: Env, name: string, minHexChars: number): string {
  const raw = required(env, name);
  if (raw.length < minHexChars) {
    throw new GateStartupError(`${name} must be at least ${minHexChars / 2} bytes. Use: openssl rand -hex 32`);
  }
  return raw;
}
