#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createAgent } from "./agent.ts";
import { openKeyStore } from "./keys.ts";
import { createServer } from "./server.ts";
import { USAGE, UsageError, parseSettings } from "./settings.ts";
import { readVault } from "./vault.ts";

// Standard output belongs to the protocol once this is serving. Anything for a person goes to
// standard error.
try {
  const argv = process.argv.slice(2);
  if (argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`);
  } else {
    const settings = parseSettings(argv, process.env);
    const agent = createAgent({
      ...settings,
      keys: openKeyStore(settings.home),
      vault: readVault(settings.vault, settings.rpcUrl),
      vaultAddress: settings.vault,
    });
    serveStdio(() => createServer(agent));
    process.stderr.write(`nullfetch-mcp is ready. Its keys are in ${settings.home}.\n`);
  }
} catch (error) {
  process.stderr.write(`${error instanceof UsageError ? error.message : "nullfetch-mcp could not start."}\n`);
  process.exitCode = 1;
}
