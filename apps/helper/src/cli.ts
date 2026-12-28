import { createServer } from "node:http";
import { NullFetchClientError, createNullFetchClient, readSessionFromStdin } from "@nullfetch/client";
import { NymError } from "@nullfetch/nym/src/errors.ts";
import { openMixnet } from "@nullfetch/nym/src/mixnet.ts";
import type { Mixnet } from "@nullfetch/nym/src/mixnet.ts";
import { refuseDirectConnections } from "@nullfetch/nym/src/node-guard.ts";
import { assertRoutable } from "@nullfetch/nym/src/routable.ts";
import { askHidden } from "./ask.ts";
import { createHelper } from "./helper.ts";
import { createGuard, inMemory, openDayBook } from "./limits.ts";
import { USAGE, UsageError, parseSettings } from "./options.ts";
import type { HelperSettings } from "./options.ts";
import { createReport, printable } from "./report.ts";
import { checkSeller, findSeller, readVault } from "./seller.ts";
import type { Seller } from "./seller.ts";

/** As long as building a tunnel can take. Nothing here gives up after a minute, as an agent does on a tool. */
const TUNNEL_MS = 180_000;

function routeThroughNym({ rpcUrl, slowLink }: HelperSettings): Mixnet {
  refuseDirectConnections();
  process.stderr.write("Connecting through the Nym mixnet. This can take a minute or two.\n");
  return openMixnet({ checkHost: new URL(rpcUrl).hostname, slowLink, readyMs: TUNNEL_MS });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const settings = parseSettings(argv, process.env);
  const session = await sessionString();
  const mixnet = settings.route === "nym" ? routeThroughNym(settings) : undefined;
  const routed = mixnet === undefined ? {} : { fetch: mixnet.fetch };
  const seller: Seller =
    settings.gate === undefined
      ? await findSeller(session, readVault(settings.vault, settings.rpcUrl, mixnet?.fetch))
      : { name: "the seller", origin: settings.gate };

  const client = createNullFetchClient({
    session,
    origin: seller.origin,
    chainId: settings.chainId,
    vault: settings.vault,
    ...routed,
  });
  if (mixnet !== undefined) assertRoutable(client.origin);
  const origin = `http://127.0.0.1:${settings.port}`;
  // A listing can name any address. This one would have each call sent round for ever.
  if (new URL(client.origin).port === String(settings.port) && client.origin.startsWith("http:")) {
    throw new UsageError(`The seller's address is ${client.origin}, which is where this would listen. Use --port.`);
  }

  if (seller.apiId !== undefined) {
    const listing = { chainId: settings.chainId, vault: settings.vault, apiId: seller.apiId };
    await checkSeller(client.origin, listing, mixnet?.fetch);
  }

  const report = createReport(seller.pricePerCall);
  const guard = createGuard({ ...routed, limits: settings.limits, days: openDayBook(inMemory()) });
  const { pricePerCall } = seller;
  const helper = createHelper({
    client,
    origin,
    openWay: mixnet === undefined ? undefined : () => mixnet.open(client.origin),
    // Without a price there are no limits either: `parseSettings` does not take one with --gate.
    ...(pricePerCall === undefined
      ? {}
      : { hold: (call) => guard.hold({ ...call, origin: client.origin, pricePerCall }) }),
    onCall: (call) => process.stdout.write(report(call)),
    onKeptBack: (header) =>
      process.stdout.write(
        `The header ${printable(header)} looks like a key of yours, so the seller is not sent it.\n`,
      ),
  });
  const server = createServer(helper);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(settings.port, "127.0.0.1", resolve);
  });
  process.stdout.write(`Signing for session ${client.sessionId}, which pays ${printable(seller.name)}.

  In place of     ${client.origin}
  use             ${origin}
  prices          ${origin}/nf/info

${mixnet === undefined ? "" : "Everything this sends goes through the Nym mixnet.\n"}${(await guard.describe()) ?? "No limit is set but the session's own. --max-call and --max-day set one."}
Every program on this machine can spend from the session while this runs. Press Ctrl+C to stop.

`);
}

async function sessionString(): Promise<string> {
  const given = process.env.NULLFETCH_SESSION?.trim();
  if (given !== undefined && given !== "") return given;
  if (process.stdin.isTTY)
    return askHidden("Paste the session string (it will not be shown): ", process.stdin, process.stderr);
  const piped = await readSessionFromStdin(process.stdin);
  if (piped === undefined) throw new UsageError("There is no session string. Set NULLFETCH_SESSION or pipe it in.");
  return piped;
}

main().catch((error: unknown) => {
  const known = error instanceof UsageError || error instanceof NullFetchClientError || error instanceof NymError;
  const busy = (error as { code?: unknown }).code === "EADDRINUSE";
  process.stderr.write(
    `${known ? error.message : busy ? "Something is already using that port. Pick another with --port." : "The helper could not start."}\n`,
  );
  process.exitCode = 1;
});
