import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDescription } from "@nullfetch/gate/src/description.ts";
import { createGate } from "@nullfetch/gate/src/gate.ts";
import type { GateOptions } from "@nullfetch/gate/src/gate.ts";
import { createReceiptBook } from "@nullfetch/gate/src/receipts.ts";
import { parseRoutes } from "@nullfetch/gate/src/routes.ts";
import { createSellerHandler } from "@nullfetch/gate/src/server.ts";
import { createGuard, inFolder, openDayBook } from "@nullfetch/helper/src/limits.ts";
import type { Limits } from "@nullfetch/helper/src/limits.ts";
import type { Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createAgent } from "../src/agent.ts";
import type { AgentOptions } from "../src/agent.ts";
import { openKeyStore } from "../src/keys.ts";
import { openReceipts } from "../src/receipts.ts";
import { openTotals } from "../src/totals.ts";
import type { Listing, Session, VaultReader } from "../src/vault.ts";

export const VAULT = "0x1111111111111111111111111111111111111111" as const;
export const OWNER = "0x2222222222222222222222222222222222222222" as const;
export const STRANGER = "0x3333333333333333333333333333333333333333" as const;
/** The key every seller here settles with, and signs receipts with. */
export const SETTLER = privateKeyToAccount(`0x${"5".repeat(64)}`);
export const APP = "https://app.example.com";
export const NOW = Math.floor(Date.now() / 1000);

export type Handler = (request: IncomingMessage, response: ServerResponse) => void;

const servers: Server[] = [];
export function stopServers(): void {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
}

export async function listen(): Promise<{ url: string; use(handler: Handler): void }> {
  let handler: Handler | undefined;
  const server = createServer((request, response) => handler?.(request, response));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    use: (value) => void (handler = value),
  };
}

export const temporaryHome = (): Promise<string> => mkdtemp(join(tmpdir(), "nf-mcp-"));

/** A vault with whatever sessions and listings a test puts in it. */
export function fakeVault(): VaultReader & { opened: Session[]; listed: Listing[]; reads: number } {
  const vault = {
    opened: [] as Session[],
    listed: [] as Listing[],
    reads: 0,
    async sessionsOf(keys: readonly Address[]) {
      vault.reads += 1;
      const wanted = new Set(keys.map((key) => key.toLowerCase()));
      return vault.opened.filter((session) => wanted.has(session.sessionKey.toLowerCase()));
    },
    listings: async () => vault.listed,
    listing: async (apiId: bigint) => vault.listed.find((listing) => listing.apiId === apiId),
  };
  return vault;
}

export function listing(apiId: bigint, endpoint: string, more: Partial<Listing> = {}): Listing {
  return {
    apiId,
    endpoint,
    name: `API ${apiId}`,
    pricePerCall: 1_000n,
    active: true,
    settler: SETTLER.address,
    ...more,
  };
}

/** An agent with an empty key folder, and a way to approve what it asks for as its owner would. */
export async function agentWith({ limits = {}, ...options }: Partial<AgentOptions> & { limits?: Limits } = {}) {
  const vault = fakeVault();
  const home = await temporaryHome();
  const keys = openKeyStore(home);
  const totals = openTotals(join(home, "calls"));
  /** What the web app reports: the listing each site says is its own, or null for one that did not answer. */
  const sites: Record<string, bigint | null> = {};
  /** What else it reports about one. */
  const says: Record<string, Record<string, unknown>> = {};
  const online = (async (url: string, init?: RequestInit) => {
    if (!url.startsWith(APP)) return fetch(url, init);
    if (url !== `${APP}/api/providers`) throw new Error(`the web app was asked for ${url}`);
    return Response.json({
      sites: Object.entries(sites).map(([origin, apiId]) => ({
        origin,
        listing: apiId === null ? null : { chainId: 97, vault: VAULT, apiId: String(apiId) },
        routes: [{ method: "any", path: "/*", units: 1 }],
        ...says[origin],
      })),
    });
  }) as typeof fetch;
  const agent = createAgent({
    keys,
    totals,
    receipts: openReceipts(join(home, "receipts")),
    guard: createGuard({ limits, days: openDayBook(inFolder(join(home, "spent"))) }),
    vault,
    chainId: 97,
    vaultAddress: VAULT,
    app: APP,
    allowLocal: true,
    fetch: online,
    ...options,
  });

  async function approve(apiId: bigint, more: Partial<Session> = {}): Promise<Session> {
    const link = /#\/buyer\?app=(0x[0-9a-fA-F]{40})/.exec(await agent.connect());
    const session: Session = {
      sessionId: BigInt(vault.opened.length + 1),
      buyer: OWNER,
      apiId,
      sessionKey: link?.[1] as Address,
      pricePerCall: 1_000n,
      expiresAt: BigInt(NOW + 3_600),
      revokedAt: 0n,
      closed: false,
      ...more,
    };
    vault.opened.push(session);
    return session;
  }
  return { agent, vault, keys, totals, home, approve, sites, says };
}

/** A real gate in front of an API, listed on the vault and serving the sessions opened there. */
export async function sellerFor(
  vault: ReturnType<typeof fakeVault>,
  apiId: bigint,
  api: Handler,
  { about, ...options }: Partial<GateOptions> & { about?: unknown } = {},
  setAside = 100_000n,
) {
  const behind = await listen();
  const received: { url: string; headers: IncomingHttpHeaders; body: string }[] = [];
  behind.use((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      received.push({ url: `${request.method} ${request.url}`, headers: request.headers, body });
      api(request, response);
    });
  });
  const receipts = createReceiptBook({ chainId: 97, vault: VAULT, account: SETTLER });
  const front = await listen();
  vault.listed.push(listing(apiId, front.url));
  const gate = await createGate({
    chainId: 97,
    vault: VAULT,
    apiId,
    publicOrigin: front.url,
    upstreamUrl: behind.url,
    sessions: {
      snapshot: async () =>
        vault.opened
          .filter((session) => session.apiId === apiId)
          .map((session) => ({
            ...session,
            setAside,
            spent: 0n,
            dailyLimit: setAside,
            dayCeiling: setAside,
            day: 0,
          })),
      lastBlockTime: () => Date.now() / 1000,
    },
    receipts,
    statePath: join(await temporaryHome(), "state.json"),
    ...options,
  });
  front.use(
    createSellerHandler({
      gate,
      apiId,
      chainId: 97,
      vault: VAULT,
      address: { trustedHops: 0 },
      price: async () => 1_000n,
      receipts,
      ...(about === undefined ? {} : { about: checkDescription(about, parseRoutes(options.routes)) }),
    }),
  );
  return { url: front.url, gate, received, owed: (id: bigint) => gate.ledger.usageOf(id).unsettled };
}
