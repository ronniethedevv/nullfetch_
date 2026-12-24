import { oneLine } from "@nullfetch/gate";
import { startSeller } from "./main.ts";

/**
 * Runs the demo seller until the process is told to stop.
 *
 * A startup failure exits non-zero with its reason and nothing else: no stack, and no address or key of
 * the RPC endpoint.
 */
const seller = await startSeller().catch((error: unknown) => {
  process.stderr.write(`The seller could not start: ${oneLine(error)}\n`);
  process.exit(1);
});

process.stdout.write(`demo seller listening on port ${seller.port}\n`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void seller.stop().then(() => process.exit(0));
  });
}
