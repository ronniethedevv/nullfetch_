import { createServer } from "node:http";
import { NullFetchClientError, createNullFetchClient, readSessionFromStdin } from "@nullfetch/client";
import { askHidden } from "./ask.ts";
import { createHelper } from "./helper.ts";
import { createGuard, inMemory, openDayBook } from "./limits.ts";
import { USAGE, UsageError, parseSettings } from "./options.ts";
import { createReport, printable } from "./report.ts";
import { checkSeller, findSeller, readVault } from "./seller.ts";
import type { Seller } from "./seller.ts";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const settings = parseSettings(argv, process.env);
  const session = await sessionString();
  const seller: Seller =
    settings.gate === undefined
      ? await findSeller(session, readVault(settings.vault, settings.rpcUrl))
      : { name: "the seller", origin: settings.gate };

  const client = createNullFetchClient({
    session,
    origin: seller.origin,
    chainId: settings.chainId,
    vault: settings.vault,
  });
  const origin = `http://127.0.0.1:${settings.port}`;
  // A listing can name any address. This one would have each call sent round for ever.
  if (new URL(client.origin).port === String(settings.port) && client.origin.startsWith("http:")) {
    throw new UsageError(`The seller's address is ${client.origin}, which is where this would listen. Use --port.`);
  }

  if (seller.apiId !== undefined) {
    await checkSeller(client.origin, { chainId: settings.chainId, vault: settings.vault, apiId: seller.apiId });
  }

  const report = createReport(seller.pricePerCall);
  const guard = createGuard({ limits: settings.limits, days: openDayBook(inMemory()) });
  const { pricePerCall } = seller;
  const helper = createHelper({
    client,
    origin,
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

${(await guard.describe()) ?? "No limit is set but the session's own. --max-call and --max-day set one."}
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
  const known = error instanceof UsageError || error instanceof NullFetchClientError;
  const busy = (error as { code?: unknown }).code === "EADDRINUSE";
  process.stderr.write(
    `${known ? error.message : busy ? "Something is already using that port. Pick another with --port." : "The helper could not start."}\n`,
  );
  process.exitCode = 1;
});
