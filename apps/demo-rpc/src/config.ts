import { GateStartupError } from "@nullfetch/gate";

/**
 * The demo seller's configuration, all of it from the environment.
 *
 * Every fault here is a startup failure. A seller that starts with a missing setting and silently
 * serves nothing, or serves without metering, is worse than one that will not start: the first
 * looks like an outage with no cause and the second gives the API away.
 *
 * Secrets are read from the environment and never logged, never echoed by an endpoint, and never
 * passed on a command line, which is world-readable in `/proc`.
 */
export interface DemoConfig {
  chainId: number;
  apiId: bigint;
  publicOrigin: string;
  upstreamUrl: string;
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
}

export type Env = Record<string, string | undefined>;

export function loadConfig(env: Env): DemoConfig {
  const config: DemoConfig = {
    chainId: integer(env, "NF_CHAIN_ID", 97),
    apiId: positiveBigint(env, "NF_API_ID"),
    publicOrigin: origin(env, "NF_PUBLIC_ORIGIN"),
    upstreamUrl: url(env, "DEMO_UPSTREAM_RPC_URL"),
    rpcUrl: url(env, "BNB_SMART_CHAIN_TESTNET_RPC_URL"),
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

  return config;
}

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (value === undefined || value.length === 0) {
    throw new GateStartupError(`${name} is not set. The demo seller needs it to start.`);
  }
  return value;
}

function integer(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw.length === 0) return fallback;
  if (!/^\d+$/.test(raw)) throw new GateStartupError(`${name} must be a whole number.`);
  return Number.parseInt(raw, 10);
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

function url(env: Env, name: string): string {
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
