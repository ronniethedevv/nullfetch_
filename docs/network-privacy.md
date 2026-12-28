# Network privacy

Encryption hides the amounts. It does nothing about who is asking. Without something in front of
it, a seller's gate sees the caller's network address on every request, and the RPC provider sees
which address reads which wallet and sends which transactions. NullFetch can send calls and chain reads
through the Nym mixnet instead, and [a report](#the-routing-report) says what actually happened on the wire. Not
everything here does that by default, and [the table below](#what-is-routed-and-what-is-not) says what does.

To give an agent this, add `--route nym` to the MCP server's settings. Nothing else changes: it is the same four
tools, slower.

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

| Traffic                                                                          | Route                                      | Why, where it goes directly                                                            |
| -------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------- |
| Everything the agent tools send: calls, chain reads, prices, the list of sellers | Mixnet, all of it, with `--route nym`      | Off by default, because it makes every call slower                                     |
| Calls and chain reads through `npm run helper`                                   | Mixnet, all of it, with `--route nym`      | Off by default, for the same reason                                                    |
| The agent console in the web app                                                 | Mixnet                                     |                                                                                        |
| The agent demo, `npm run agent`                                                  | Mixnet                                     |                                                                                        |
| The buyer dashboard's chain reads                                                | Mixnet, when the buyer turns the switch on | Off by default, for the same reason                                                    |
| Your own program with `@nullfetch/client`                                        | Direct, unless you give it a routed fetch  | It is your program's choice                                                            |
| Nym's directory and an entry gateway                                             | Direct                                     | They are how a connection to the mixnet is made. They see your address, not your calls |
| Transactions approved in a browser wallet                                        | Direct                                     | The wallet uses its own connection, which a page cannot route                          |
| Calls to Zama's relayer                                                          | Direct                                     | Zama's SDK has no way to supply another fetch                                          |
| The check on which sellers are confirmed                                         | From the web app's server                  | Sellers see that server and nobody else                                                |
| A seller's own gate and settlement traffic                                       | Direct                                     | A seller's server address is public anyway                                             |

The wallet and the relayer are limitations, not oversights, and the app says so on screen rather than
leaving them to be discovered. They are only used by the person who approves the budget, and by nothing an
agent or a program does afterwards.

Without `--route nym`, the seller and the RPC provider see the address of the machine the agent tools or the
helper run on. The helper also looks its session up on chain when it starts, so the RPC provider sees that
address next to the session number. `--gate` with the seller's address skips that.

Finding out which sellers are confirmed means asking every one of them, and anyone can become one. Asked
from a browser, opening the Providers page would show the buyer's address to all of them. So the web app's
server asks, always all of them at once, and neither they nor the server learn which one a buyer is
interested in. A provider's own page is filled from the same answer, so opening one asks nobody. The agent
tools get the list from the same place. Looking at one seller with `list_apis` and a number does ask that seller,
and so does the helper when it starts, over whichever route is on.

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

Each place has a second layer, for a mistake in our own code.

In the agent tools and the helper, Nym's client runs in a thread of its own. With `--route nym` the rest of the
program is not allowed to open a connection at all, except to the machine it is on. An attempt is refused before
the name is even looked up, so a request that forgot the mixnet fails instead of going out. The thread is given
the requests and none of the program's keys or settings. This is a guard against mistakes and not a sandbox: it
covers TCP connections, the only kind the program makes, and code that set out to get round it could.

In the browser, a leak guard replaces `fetch` and `XMLHttpRequest` for the
duration, and refuses a direct request to a routed host rather than sending it. It records each
refusal, and a refusal that the page did not deliberately ask for is what marks a bypass. It cannot
see `WebSocket`, `sendBeacon`, `EventSource`, image and script sources or cross-origin frames, so the
agent console carries its own content security policy for those. The policy names no host for the
seller. WebSockets are the exception: the policy has to allow `wss:` broadly because gateway
hostnames come from the topology at runtime, and `wss:` matches every host. Nothing in the console
opens a WebSocket. That is a property of the code rather than of the policy, and
`docs/threat-model.md` lists it as an open gap.

## The cost

Routing is slower. Nym gives 4 to 30 seconds for tunnel setup, and roughly 0.6 to 2.6 seconds for a
JSON-RPC call once a host has been reached. Our own runs are further down and sit inside those.

The first request to a host is the slow one: 7 to 13 seconds in our runs from a fast connection, because
the name lookup and the TLS connection both go over the mixnet too. A paid call is the wrong request to spend
on that. It is signed with a time the gate stops accepting after a minute, and it is never repeated. So the
agent console, the agent demo, the agent tools and the helper first ask the seller's free `/nf/whoami`, for up to a
minute or two, and sign nothing until it answers. If it never does, nothing was sent that could be charged for. The console then reads what
the seller sells at `/nf/info`, also free and also through the mixnet, and sends the cheapest example it finds there.

Some exits do not work. In 2 of the 24 tunnels we brought up while measuring this, the exit gateway accepted the
connection and then sent nothing back at all, and from the outside that looks like a tunnel that is up. So before the
tunnel is called ready, the program or page looks up the name of the host it is about to
use, through the tunnel. If nothing comes back in 25 seconds, that exit is dropped and a tunnel is built through another
one, once. No request is sent through an exit that has not answered.

It also costs upload, all the time the tunnel is up. Nym's client sends a packet at a steady rate whether or
not there is anything to say, so that someone watching the line cannot tell when a real request goes out. On
a connection with less upload than that needs, the packets queue and real requests wait behind them until
they time out. The tunnel comes up and then nothing gets through it. We measured where that starts by
narrowing the upload of a machine running the agent console in Chrome, one to five runs at each speed, on 2026-12-23:

| upload      | everything on (the default) | "My connection is slow", or `--slow-link` |
| ----------- | --------------------------- | ----------------------------------------- |
| 2000 kbit/s | works                       |                                           |
| 1500        | works                       |                                           |
| 1300        | works                       |                                           |
| 1200        | works, 12 seconds a request |                                           |
| 1100        | 1 run in 3 got an answer    | works                                     |
| 1000        | no answers in 3 runs        | works                                     |
| 400         | tunnel does not come up     | works                                     |
| 250         |                             | works                                     |
| 200         |                             | tunnel up, no answers                     |

The switch, off by default, stops the steady stream and keeps the slower one of cover messages. The seller
and the exit gateway see exactly what they saw before, and the seller still does not get your address. What
gets weaker is the protection against someone watching your own connection, who can tell more easily when
you send. The routing report says which way a run was made.

That filler is about a megabit a second, or ten gigabytes a day. So the agent tools and the helper build the tunnel when
something first has to be sent, shut it after ten minutes without use, and build another for the next request. An agent
that has waited 40 seconds for a tunnel is told that nothing was sent, and can ask again.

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

[docs/routing-report.json](routing-report.json) is a real one. `npm run nym:report` made it on a GitHub machine on
2026-12-28, by using the agent tools as an agent does: each tool five times directly, then five times through the
mixnet, with a budget approved on BSC Testnet and real paid calls. The seller
[settled them](https://testnet.bscscan.com/tx/0x5038cd2d29510d68f7f83288e6d3823036f1d77705e5238a9d7f47f8d13f73af) six minutes later.

**Every flow.** All the agent tools sent went through Nym: 91 requests to three hosts. The only direct connections were the
5 that Nym's own client made to build the tunnel, to Nym's directory and an entry gateway.

**The source address.** Asked directly, an echo service saw the machine's own address, in `68.220.0.0/16`. Through Nym it
saw one in `137.74.0.0/16`, an address Nym publishes as one of its nodes, though not as an active exit gateway. The
seller, asked separately, saw `137.74.0.0/16` too.

**No way round.** The report makes three checks that nothing went out by accident:

- It watches every connection the program opens while the tools run. There were none.
- Then it sends the seller a direct request on purpose. It was refused before the seller's name was looked up.
- Last, it starts the real program under `strace`, where the operating system lists every name it looks up and every
  address it connects to, and uses `list_apis`. Run directly, it looked up all three hosts. Run through Nym, it looked up
  none of them. That list comes from the operating system and not from our code.

**What it costs in time.** The tunnel took 14 seconds to build, once. After that:

| one request                       | times each way | directly | through Nym | slowest through Nym |
| --------------------------------- | -------------- | -------- | ----------- | ------------------- |
| Read the chain (BSC Testnet)      | 71             | 98 ms    | 871 ms      | 5,061 ms            |
| Get the list of confirmed sellers | 5              | 14 ms    | 1,034 ms    | 9,212 ms            |
| Read the seller's prices          | 5              | 155 ms   | 613 ms      | 7,830 ms            |
| Pay for an API call               | 5              | 205 ms   | 739 ms      | 957 ms              |
| Fetch the seller's signed receipt | 5              | 146 ms   | 664 ms      | 759 ms              |

| what the agent waits for                                    | times each way | directly | through Nym | slowest through Nym |
| ----------------------------------------------------------- | -------------- | -------- | ----------- | ------------------- |
| `list_apis`: what is on sale                                | 5              | 238 ms   | 4,635 ms    | 19,158 ms           |
| `list_apis` with a number: one seller's prices and examples | 5              | 370 ms   | 2,281 ms    | 9,394 ms            |
| `status`: what is approved and spent                        | 5              | 432 ms   | 4,175 ms    | 6,336 ms            |
| `call`: pay for an answer and keep its receipt              | 5              | 810 ms   | 4,640 ms    | 5,551 ms            |

A tool makes several requests, one after another, so the agent feels more than one of these delays. None of the requests
failed, either way. The slowest are first requests to a host, which also open the connection through the mixnet.

### What passes and what does not

A report passes only if every check did: the two addresses differ, Nym's lists do not rule the second one out, nothing
went direct during the run, the deliberate attempt was refused, the watched program looked up nothing it should not have, and
every tool worked.

The lookup says which of Nym's lists held the address, because the answers are different facts. One in the set of
active exit gateways is the strongest finding. One that is a published node outside that set still shows that a Nym node
relayed the call, and is common. Only an address in neither list fails a run, and only if both lists could be read:
Nym marks these endpoints as unstable, and a list that will not load reads as `unknown`.

The agent console makes a smaller report of its own, in the page, and so does the agent demo.

### It stores comparisons, not addresses

The direct leg of the source check records whoever ran it, so a report produced on a laptop or a
phone would otherwise carry that person's home or mobile address, and the report is uploaded as a
workflow artifact. Recording one would also contradict this project's own rule never to log a
caller's address.

So the fields are a boolean for whether the two legs differed, one of `active-exit-gateway`,
`published-node`, `not-published` or `unknown` for where Nym's lists place the routed address, and
at most a truncated form of each address. The seller's own answer gets the same treatment.

### What a passing report does not prove

It proves that an intermediary relayed the traffic, that the address the destination saw belongs to
one of Nym's published lists, and that no direct connection of the observed class was made during
that run. Which list is part of the finding, not a detail: a run whose address was a published node
rather than an advertised exit gateway proves a Nym node carried the traffic and nothing about that
node's advertised role. Where a list could not be read, the middle claim is not proven at all. The
report's own `about` text carries a different sentence for each of the four cases, and the
console's verdict follows it, so neither can state more than the run established.

It proves nothing about mixing. Nothing about timing correlation by an observer watching both ends.
Nothing about any run but its own. And in Node it is self-attestation: the same codebase audits
itself, against a demo seller that is also ours. A reader who wants more than that should run it
themselves against a seller they control.

## Running it yourself

```bash
npm run nym:report
```

It needs a real mixnet connection and takes about two minutes. It needs no wallet: without a budget it covers everything
but `status` and paid calls. To have those as well, give it some minutes to wait, open the link it prints and approve a small
budget:

```bash
NYM_APPROVAL_WAIT_MIN=15 npm run nym:report
```

It is also a manual GitHub workflow, `nym-smoke`, which keeps the report as an artifact. The `strace` check is skipped, and
left out of the report, on a machine that does not have it.

It does not run in CI. A mixnet route is chosen fresh each time and cannot be made deterministic, so
a test that depends on one would fail for reasons that have nothing to do with the code. What CI
does check is that the routed path is the only path: unit tests assert that every gate and RPC call
goes through the injected fetch, that a rejecting mixnet fetch surfaces an error rather than
falling back, and that a direct connection is refused.

## Earlier live runs

Four runs of an earlier, smaller report, on GitHub machines on 2026-12-23. It timed an echo service and not the agent tools.

| run | tunnel setup | routed median | direct median | where the address was                 | what the run recorded |
| --- | ------------ | ------------- | ------------- | ------------------------------------- | --------------------- |
| 1   | 7,818 ms     | 1,000 ms      | 100 ms        | an active exit gateway                | PASS, but no artifact |
| 2   | 5,886 ms     | 672 ms        | 114 ms        | a published node, not an exit gateway | FAIL                  |
| 3   | 8,019 ms     | 1,550 ms      | 117 ms        | a published node, not an exit gateway | PASS                  |
| 4   | 6,516 ms     | 702 ms        | 29 ms         | an active exit gateway                | PASS                  |

Run 4 was the first with a seller to ask. It called the hosted demo seller through the mixnet, and that
seller's own `/nf/whoami` reported `138.226.0.0/16`, the exit gateway's range and not the runner's
`20.55.0.0/16`. The first request to it took 7.2 seconds, which includes connecting through the mixnet.

Every run compared the two addresses and found them different, and every bypass check was clean:
no undeclared direct connection in any of them. Routed calls took between 0.7 and 1.6 seconds, and six
to twenty-four times as long as a direct one, which is the honest spread from four runs rather than a
figure to quote as typical.

Two of the four came out of nodes that were not in the active exit-gateway list. Those addresses
were checked against the full node set by hand afterwards: run 2's `137.74.0.0/16` holds exactly
two published Nym nodes and no exit gateway, and run 3's `185.175.0.0/16` the same. The lists move
underneath this as well, going 180 to 177 active exits and 893 to 891 nodes between two reads
minutes apart.

The verdict column is what each run actually wrote, not what today's code would say, so two of the
rows need their history. Runs 1 and 2 ran under the earlier check, which asked only whether the
address was an active exit gateway. Run 2's FAIL is that check being too narrow rather than
anything going wrong: the traffic left through a Nym node, as the run's own report records. Run 1
passed and produced no artifact, because the process did not exit after writing its report and the
job was cancelled at its twenty minute timeout, which cancelled the upload with it. Runs 3 and 4 ran
under the check described above. Each defect was found by the run that hit it, and fixed before the next.

**Signed calls** have gone through as well. The workflow signs a request with a key that was never approved,
sends it to the hosted seller through the mixnet, and expects the gate's refusal back. On 2026-12-23 four
runs of the current code did that, two of them on links slowed by 150 and 300 ms. Finding the seller took
7.7 to 12.7 seconds, and the signed request after it 0.9 to 1.3 seconds. A slow link has a limit: with 300 to
700 ms added, the tunnel itself failed to come up in 7 of 10 attempts, because Nym's gateway closed the
connection during setup. Nothing is sent when that happens.

**A paid call** has run end to end: approved session, signed call, answer, settlement. On 2026-12-24
the live agent console sent it from an ordinary desktop browser to the hosted seller. The tunnel took
22.9 seconds to come up, the paid call was answered in 686 ms, and it did not go direct. The seller
[settled it](https://testnet.bscscan.com/tx/0x14c811834e88cc57e7d30df199d39a592087579b41e5609a942be18a77c1c447)
four minutes later. The amount in that transaction is encrypted; read with the seller's own key, it is
the price of one call.

Two earlier tries from the same browser failed, and neither was charged. They led to the slow-connection
switch and the exit check described above.

On 2026-12-27 a second run did the same on the current contract, from the deposit to the withdrawal, and
[its usage settled](https://testnet.bscscan.com/tx/0xd064c728f26076d124e1f16677e03cb314602ccb4546023663d117b6206b2e44)
a minute after the app was revoked. That makes two runs, both ours.

The address comparison got no answer from either side the first time. On a second try the same day it
worked: the seller saw a different address from the caller's own, one that Nym publishes as a node,
though not as an active exit gateway.

The likely cause of the first result is upload. We got the same message in a run limited to 1150
kbit/s, with a tunnel that took as long to come up (22.6 seconds): the filler was using the line, and
the direct lookups of the caller's own address failed. At that speed it worked with the switch on. At
1200 and above, and at 1000 with the switch on, it worked in all six runs that got a tunnel.

The fail-closed behaviour is checked in a browser by counting requests at the network layer: with
the switch off, six requests to the RPC host; with it on and the tunnel down, zero, including after
a remount that refetches everything.
