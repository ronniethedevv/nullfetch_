import { startSeller } from "./main.ts";

/**
 * Runs the demo seller until the process is told to stop.
 *
 * A startup failure exits non-zero with its message and nothing else: the message is written by
 * the configuration loader and names settings, never values.
 */
const seller = await startSeller().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "the seller failed to start"}\n`);
  process.exit(1);
});

process.stdout.write(`demo seller listening on port ${seller.port}\n`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void seller.stop().then(() => process.exit(0));
  });
}
