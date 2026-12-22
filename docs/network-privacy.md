# Network privacy

Encryption hides the amounts. It does nothing about who is asking. Without something in front of
it, a seller's gate sees the caller's network address on every request, and the RPC provider sees
which address reads which wallet and sends which transactions. NullFetch sends those calls through
the Nym mixnet instead, and produces a report saying what actually happened on the wire.

This document says what that hides, what it does not, what is not routed at all, and how to check
the claim rather than take it. `docs/confidentiality.md` covers the encrypted values.
`docs/threat-model.md` covers the rest.

## What routing changes

A routed request crosses the mixnet and leaves from an exit gateway, so the destination sees the
exit's address rather than yours. TLS runs end to end inside the tunnel.

| Who is watching              | What they see                                                               |
| ---------------------------- | --------------------------------------------------------------------------- |
| The seller, the RPC provider | An exit gateway's address. Not yours                                        |
| The entry gateway            | Your address, and that you are using Nym. Not where the traffic is going    |
| The exit gateway             | Which host and port were reached. Not who reached them, and not the content |
| Your network provider        | That you are talking to a Nym gateway                                       |
| Anyone reading the chain     | Everything the chain says, exactly as before                                |

That last row matters more than the others. Routing changes who sees your network address. It
changes nothing about the ledger. A session's buyer address and which API it pays are public
whatever route the calls take, and nothing here should be read as hiding them.

Resistance to someone watching both ends at once comes from Nym's mixing and cover traffic, and is
Nym's claim rather than this project's. Both are left on by default. Turning them off lowers latency
and lowers that resistance.

## What is routed, and what is not

| Traffic                                    | Route                                              |
| ------------------------------------------ | -------------------------------------------------- |
| An agent's paid calls to a seller's gate   | Mixnet                                             |
| An agent's chain reads and transactions    | Mixnet                                             |
| The agent console in the web app           | Mixnet                                             |
| The buyer dashboard's chain reads          | Mixnet, when the buyer turns the switch on         |
| Transactions approved in a browser wallet  | Direct. The wallet uses its own connection         |
| Calls to Zama's relayer                    | Direct                                             |
| A seller's own gate and settlement traffic | Direct. A seller's server address is public anyway |

The two direct rows are limitations, not oversights, and the app says so on screen rather than
leaving them to be discovered.

A browser extension's wallet sends its own transactions over its own connection. A web page cannot
route that and should not pretend to.

Zama's SDK, at the version this is built against, exposes the relayer URL, retry count and retry
delay, and no hook for supplying a different fetch. Patching the global `fetch` to force it would
route the call, and would also be a change made behind the user's back to code the user did not
choose, so it is not done. The relayer therefore sees the address of whoever is decrypting their own
numbers. Asking Zama for a supported hook is an open item.

## Failing closed

The rule is that in routed mode a request either goes through the tunnel or does not go at all.
There is no fallback to a direct connection under any timeout, in development as much as anywhere
else. A fallback is the obvious response to a tunnel that hangs, which is exactly why it is written
down as forbidden: it would turn a privacy feature into a privacy feature that stops working under
load, silently, at the moment it is most needed.

In practice that means three things. A request made while the tunnel is still coming up waits for
it. A request made when the tunnel has failed raises an error and sends nothing. And tunnel state is
read from the setup promise rather than from the driver's own status call, because when setup hangs
that call keeps reporting `connecting` indefinitely, and a screen gated on it would show a healthy
tunnel that does not exist.

In the browser there is a second layer. A leak guard replaces `fetch` and `XMLHttpRequest` for the
duration, and refuses a direct request to a routed host rather than sending it. It records each
refusal, and a refusal that the page did not deliberately ask for is what marks a bypass. It cannot
see `WebSocket`, `sendBeacon`, `EventSource`, image and script sources or cross-origin frames, so the
agent console carries its own content security policy for those. The policy names no host for the
seller. WebSockets are the exception: the policy has to allow `wss:` broadly because gateway
hostnames come from the topology at runtime, and `wss:` matches every host. Nothing in the console
opens a WebSocket. That is a property of the code rather than of the policy, and
`docs/threat-model.md` lists it as an open gap.

## The cost

Routing is slower, and the honest figures are Nym's own until a live run produces ours. Nym gives 4
to 30 seconds for tunnel setup. The first request to a host takes several seconds. After that, a
JSON-RPC call is roughly 0.6 to 2.6 seconds.

Two consequences worth stating. Routed calls use a 60 second timeout, which is long enough that a
screen has to show tunnel state rather than appear frozen. And aborting or timing out does not
cancel a request already inside the tunnel, so a call that failed on your side may still have been
served and charged. Nothing retries a paid call automatically. That decision belongs to whoever is
paying.

Routed destinations have to be HTTPS on port 443. Nym's exit policy accepts 443 for general hosts,
and plain HTTP would be readable at the exit gateway.

A seller needs to do nothing to accept routed traffic, with one exception: a gate must not rate
limit or block by network address, because many unrelated callers share a few exit addresses. The
gate in this repository keys nothing on an address, and the demo seller's `/nf/whoami` echoes the
caller's own address back in the response and stores none of it.

## The Routing Report

A run can produce `routing-report.json`, which is the evidence for everything above. It makes three
checks.

**A positive check.** Fetch an echo service directly and through the mixnet. If the two legs report
different addresses, the routed request did not leave from this machine's own address. Then look the
routed address up in Nym's published set of active exit gateways. That turns "the two differ" into
"the destination saw a Nym exit". The exit set endpoint is marked unstable by Nym, so a lookup that
fails reads as `unknown` rather than as a failed check.

**A negative check.** Watch for direct connections for the whole run and record every one. The rule
is deny by default rather than matching on a hostname, because matching a name would miss a
connection made straight to an IP address. Connections during setup, to the nym-api and the entry
gateway, are expected and recorded as such. Any undeclared connection after the tunnel is up is a
bypass and fails the run.

**Enforcement, where there is any.** In Node there is none in process: a detected bypass fails the
run and the test. In the browser the leak guard refuses the request and the content security policy
covers what the guard cannot see.

### What a report looks like

The schema below is produced by the report builder in `packages/nym/src/report.ts`. The values are
placeholders, not a live run: see the gap at the end of this document.

```json
{
  "about": "This report proves that an intermediary relayed the traffic, that the source address the destination saw belongs to Nym's published set of active exit gateways, and that no direct connection of the observed class was made during the run. It proves nothing about mixing, nothing about timing correlation by someone watching both ends, and nothing about any run but this one. In Node it is also self-attestation: the same codebase audits itself, against a demo seller that is also ours.",
  "generatedAt": "2026-12-22T10:00:00.000Z",
  "pass": true,
  "flows": [
    { "destination": "demo-seller.example:443", "route": "nym", "calls": 2, "medianMs": 1480 },
    { "destination": "bsc-testnet-rpc.publicnode.com:443", "route": "nym", "calls": 1, "medianMs": 980 },
    {
      "destination": "api.ipify.org:443",
      "route": "direct",
      "reason": "the direct leg of the source-address comparison, which is the point of the check",
      "calls": 1,
      "medianMs": 90
    }
  ],
  "sourceAddress": {
    "service": "https://api.ipify.org",
    "routedSourceDiffersFromDirect": true,
    "routedSourceIsKnownNymExit": true,
    "directSource": "203.0.113.x",
    "routedSource": "198.51.100.x"
  },
  "bypass": { "pass": true, "bypasses": [], "counts": { "setup": 2, "app": 0 } },
  "latency": { "tunnelSetupMs": 11200, "routedMedianMs": 1120, "directMedianMs": 90 }
}
```

A report passes only when every check passed: no undeclared direct connection, the two source
addresses differ, and the exit lookup did not come back false. Any direct flow in `flows` carries a
reason, and a direct connection without one is in `bypass.bypasses` instead.

The caveat is in the file rather than only in this document, because a file named
`routing-report.json` containing `pass: true` invites a stronger reading than the evidence supports.

### It stores comparisons, not addresses

The direct leg of the source check records whoever ran it, so a report produced on a laptop or a
phone would otherwise carry that person's home or mobile address, and the report is uploaded as a
workflow artifact. Recording one would also contradict this project's own rule never to log a
caller's address.

So the fields are a boolean for whether the two legs differed, `true`, `false` or `unknown` for
whether the routed address is a known exit, and at most a truncated form of each address. The
seller's own answer gets the same treatment.

### What a passing report does not prove

It proves that an intermediary relayed the traffic, that the address the destination saw belongs to
Nym's published set of active exit gateways, and that no direct connection of the observed class was
made during that run. Where the exit set could not be read, the middle one of those is not proven,
and both the report's own `about` text and the console's verdict say so rather than claiming it.

It proves nothing about mixing. Nothing about timing correlation by an observer watching both ends.
Nothing about any run but its own. And in Node it is self-attestation: the same codebase audits
itself, against a demo seller that is also ours. A reader who wants more than that should run it
themselves against a seller they control.

## Running it yourself

```bash
npm run nym:smoke
```

This needs a real mixnet connection and takes a minute or two. It is also a manual GitHub workflow,
`nym-smoke`, which uploads the report as an artifact and can be run a second time with cover traffic
disabled to compare the latency cost.

It does not run in CI. A mixnet route is chosen fresh each time and cannot be made deterministic, so
a test that depends on one would fail for reasons that have nothing to do with the code. What CI
does check is that the routed path is the only path: unit tests assert that every gate and RPC call
goes through the injected fetch, and that a rejecting mixnet fetch surfaces an error rather than
falling back to the global one.

## The gap

There is no live Routing Report in this repository yet, and no latency measured against a real
mixnet. Every figure in this document is Nym's own published figure, and the report above is a
schema with placeholder values.

The reason is specific rather than general: in the cloud environment this was built in, the tunnel
reaches an entry gateway and opens its websocket but never becomes ready, across four different
option sets. The routed code paths are tested against fakes and against real failures, and the
fail-closed behaviour has been checked in a browser by counting requests at the network layer: with
the switch off, six requests to the RPC host; with it on and the tunnel down, zero, including after
a remount that refetches everything.

What is missing is the run that produces a real report. When it happens, the report and the measured
latency replace the placeholders here, and this section says so instead.
