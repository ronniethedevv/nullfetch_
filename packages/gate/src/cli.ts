import { loadGateConfig } from "./config.ts";
import { oneLine } from "./errors.ts";
import { startGate } from "./runner.ts";

/**
 * Runs a gate in front of the API in `NF_UPSTREAM_URL` until the process is told to stop.
 *
 * A startup failure exits non-zero with its reason and nothing else: no stack, and no address or key of
 * the RPC endpoint.
 */
async function main(): Promise<void> {
  const gate = await startGate(loadGateConfig(process.env));
  process.stdout.write(`gate listening on port ${gate.port}\n`);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void gate.stop().then(() => process.exit(0));
    });
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`The gate could not start: ${oneLine(error)}\n`);
  process.exit(1);
});
