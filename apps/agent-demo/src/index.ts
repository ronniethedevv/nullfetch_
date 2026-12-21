// @nullfetch/agent-demo: a CLI agent that spends through a session, over Nym by default.
//
// The session string comes from NULLFETCH_SESSION or stdin, never from an argument: a command
// line is world-readable in /proc. A detected bypass fails the run.

export { runAgent } from "./agent.ts";
export type { AgentResult, RunOptions, StopReason } from "./agent.ts";
export { USAGE, UsageError, parseOptions, readSessionFromStdin } from "./options.ts";
export type { AgentOptions, Route } from "./options.ts";
