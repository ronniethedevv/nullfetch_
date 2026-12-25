import { writeFile } from "node:fs/promises";
import { readSessionFromStdin } from "@nullfetch/client";
import { formatRoutingReport } from "@nullfetch/nym";
import { runAgent } from "./agent.ts";
import { USAGE, UsageError, parseOptions } from "./options.ts";

/**
 * The agent, as a command.
 *
 * It exits non-zero on a bypass, on a failure, and when no call was served, so a smoke run in CI
 * fails loudly rather than producing a green tick and a report nobody reads.
 */
async function main(): Promise<number> {
  // `cat session.txt | agent` works without the string ever being an argument or sitting in the environment. With
  // one in the environment stdin is left alone: under a job runner it can be a pipe that nobody ever closes.
  const given = process.env.NULLFETCH_SESSION?.trim() ?? "";
  const piped = given === "" ? await readSessionFromStdin(process.stdin) : undefined;
  const env = piped === undefined ? process.env : { ...process.env, NULLFETCH_SESSION: piped };

  let options;
  try {
    options = parseOptions(process.argv.slice(2), env);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n\n${USAGE}\n`);
      return 2;
    }
    throw error;
  }

  const result = await runAgent({ options });

  if (result.report !== undefined) {
    process.stdout.write(`\n${formatRoutingReport(result.report)}\n`);
    if (options.report !== undefined) {
      await writeFile(options.report, `${JSON.stringify(result.report, null, 2)}\n`, "utf8");
      process.stdout.write(`\nreport written to ${options.report}\n`);
    }
    if (!result.report.bypass.pass) {
      process.stderr.write("\na direct connection was made to something undeclared: this run failed\n");
    }
  }

  return result.ok ? 0 : 1;
}

const code = await main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "the agent failed"}\n`);
  return 1;
});

// Exit rather than fall off the end: the mixnet client keeps the process alive after its tunnel is shut down, and
// by this line the report is written.
process.exit(code);
