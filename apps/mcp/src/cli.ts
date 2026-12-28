#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { openMixnet } from "@nullfetch/nym/src/mixnet.ts";
import type { Mixnet } from "@nullfetch/nym/src/mixnet.ts";
import { refuseDirectConnections } from "@nullfetch/nym/src/node-guard.ts";
import { assemble } from "./assemble.ts";
import { createServer } from "./server.ts";
import { USAGE, UsageError, parseSettings } from "./settings.ts";

// Standard output belongs to the protocol once this is serving. Anything for a person goes to
// standard error.
try {
  const argv = process.argv.slice(2);
  if (argv.includes("--help")) {
    process.stdout.write(`${USAGE}\n`);
  } else {
    const settings = parseSettings(argv, process.env);
    let mixnet: Mixnet | undefined;
    if (settings.route === "nym") {
      refuseDirectConnections();
      mixnet = openMixnet({ checkHost: new URL(settings.rpcUrl).hostname, slowLink: settings.slowLink });
    }
    const agent = assemble(settings, mixnet);
    serveStdio(() => createServer(agent));
    const how = mixnet === undefined ? "" : " Everything it sends goes through the Nym mixnet.";
    process.stderr.write(`nullfetch-mcp is ready. Its keys are in ${settings.home}.${how}\n`);
  }
} catch (error) {
  process.stderr.write(`${error instanceof UsageError ? error.message : "nullfetch-mcp could not start."}\n`);
  process.exitCode = 1;
}
