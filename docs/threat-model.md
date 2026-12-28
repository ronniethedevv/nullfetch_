# Threat model

NullFetch is prepaid API access where the amounts stay encrypted. A buyer funds one balance in a
confidential token, approves each app with its own capped budget, and the app signs every request
with a key that is only good for that budget. This document says what that protects, what it does
not, and what you are trusting when you use it.

It covers the deployed contract, the seller's gate, the client that signs requests, the web app, and
the network path between an agent and a seller. It is written against the code in this repository
and the deployment recorded in `deployments.json`. Where something is a limitation rather than a
defence, it is in here as a limitation.

## What is public, whatever else is true

The chain is public and nothing in this design hides it. Anyone can read:

- Which address deposited, opened an app, revoked one, closed one or withdrew, and when.
- Which sessions a seller has given money back for, and when. Not how much.
- Which API each app pays, and the address that registered it.
- The price per call. It is the only money value in NullFetch that is not encrypted.
- Which sessions had usage in each settlement batch, and when the batch landed.
- The amount converted into the confidential token, and the amount converted back out.

Encrypted balances, set-asides, daily limits, spending and seller revenue are not public. What follows is about
those, and about the network path.

## What you are trusting

Five things, and none of them is NullFetch.

**Zama's key management.** Encrypted values are decryptable by a threshold of Zama's KMS nodes.
That is how the protocol works and it is not something this design can remove. The exact threshold
is not stated in any official source we could reach: the protocol registry, the documentation and
the SDK presets name the KMS verifier and no threshold. Do not take a number for this from anywhere
that is not Zama.

**Zama's relayer, for reading an encrypted number and for sending one.** Both go through it. If it is
down you cannot read your numbers, deposit or approve an app, and a seller cannot settle, which costs them
any usage still unsettled when the grace window ends. You can still revoke, close a session and withdraw.
Those send no amount and need no decryption.

It can also be up while new numbers stay unreadable for hours, as on
[24 December 2026](https://status.zama.org/incident/1165879). Approving still worked then. Depositing did
not, because the app reads your wallet's balance first, and a newly approved app was refused until the
seller's gate could read its budget.

**The seller's metering, up to the cap you set.** There is no dispute process. Inside the amount you
set aside, the seller's count of your calls is what settles, and so is what they say each route costs. A
seller can price a route at several times the listing's price, shows those prices at `/nf/info`, and can
change them while your session is open. What the contract guarantees is that it can never take more than
the figure you set aside, nor more in one UTC day than the daily limit, if you set one. Both are yours to choose.

You can notice a wrong count, and you cannot undo it. The seller can, by paying you back from their revenue. Each answer says what the call cost, the agent tools and the
helper add that up, and the app shows what was really taken. If more was taken than your calls explain, the
seller took more than it said or someone else has the key, and the thing to do is revoke. The sum is not
exact. A call with no clear answer may or may not have been charged, calls signed with another copy of the
key are not in it, and what was taken is a few minutes behind, because sellers settle every so often.

You can prove an answer to someone else. For ten minutes after one, the app that asked for it can fetch a receipt,
which the seller signs with the key it settles with. It names the request, the status, the cost, a hash of the body
and what the session has cost so far, so a seller cannot deny any of it later. If the vault takes more than the total
on your last receipt and the calls after it, the seller has signed for less than it took. What a receipt does not do is
below, under [the gaps](#known-gaps-not-closed).

**The seller's custody of the settler key.** That key can settle usage for sessions on its own API,
and it can read the set-aside and spending of those sessions. Whoever holds it can do both. It
cannot touch a buyer's balance, another API, or anything beyond the amounts buyers already set
aside for it.

**Nym, for network privacy, exactly as far as Nym documents.** The mixing and cover traffic are what
resist someone watching both ends of a connection. This project claims nothing beyond that, and
nothing about on-chain privacy from routing. A person can turn on "My connection is slow", which sends much
less cover traffic and so gives some of that resistance up. It is off by default, nothing in the code turns
it on, and the routing report records it.

## The vault has no privileged role

There is no owner, no admin, no pause, no upgrade path and no proxy. The constructor stores one
immutable address, the confidential token. There are twelve state-changing entry points and every
one of them is bound to the party it concerns: an API's owner, a session's buyer, an API's settler,
or anyone at all for the two that are deliberately open.

That is a checkable claim rather than a promise. The deployment on BSC testnet is a single
non-upgradeable contract at `0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F`, and its source is verified
against `contracts/src/NullFetchVault.sol` on Sourcify as an exact match, both runtime and creation
bytecode. BscScan does not render a Sourcify match on its source tab, so read it at
`sourcify.dev/server/v2/contract/97/0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F`.

The two open entry points are worth naming. `registerApi` is permissionless, which is the risk
described under lookalike listings below. `closeSession` is permissionless once a session's window
and the two hour settlement grace have both passed, which is a protection: it means a buyer's unspent
set-aside can be returned by anyone, and nobody can hold it hostage by refusing to act.

## What an attacker gets

| If this is compromised                      | What it gets                                                                                                                                                                                                                                                                                                                                                               | What it does not get                                                                                                                   |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| The seller's servers                        | The settler key, which can settle up to the set-asides of that API's open sessions, or their daily limits each day, read their amounts, and sign receipts in the seller's name. The seller's own key to the API behind the gate, if that API needs one. The revenue, if the settler also owns the listing, as the demo seller's does. Whatever buyers send while it lasts. | Any buyer's balance, any buyer's other apps, any key a buyer or their app holds, anything belonging to another seller.                 |
| One app or agent                            | That one session key. It can spend up to the remaining set-aside, and no more in a day than the daily limit, until the session expires or the buyer revokes it.                                                                                                                                                                                                            | Anything beyond that session. The key is not a credential at the seller, and it cannot be used against a second API or a second buyer. |
| Logs, traces, a proxy, a shared machine     | Signed requests, which stop being usable after 60 seconds and cannot be used twice.                                                                                                                                                                                                                                                                                        | A reusable secret. There is no bearer token to steal: every request carries its own signature over its own body.                       |
| The buyer's browser session                 | Whatever the buyer can do, which is everything on their own balance.                                                                                                                                                                                                                                                                                                       | Nothing belonging to anyone else. The web app holds no server-side state and no key of its own.                                        |
| NullFetch, or whoever deployed the contract | Nothing. NullFetch runs no server in the payment path, holds no privileged function and has no decryption right.                                                                                                                                                                                                                                                           | Anything at all. The deployer's address has no standing in the contract once the constructor has run.                                  |
| Whoever hosts the web app                   | What a buyer sees there: which listing is called confirmed, and what the wallet is asked to sign.                                                                                                                                                                                                                                                                          | Any encrypted number, or any transaction the wallet's owner does not sign.                                                             |
| The RPC provider or the seller's host       | Which addresses transact and when, which is already public, and the caller's network address if the call was not routed.                                                                                                                                                                                                                                                   | Any encrypted amount.                                                                                                                  |

The 60 second figure is the request window: a signed request is refused if its timestamp is more
than 5 seconds ahead of the seller's clock or more than 60 seconds behind it, and its nonce is
remembered for 180 seconds, which is longer than the window so that no nonce expires while it is
still valid. A caller whose clock is wrong is refused before anything is served, so the client signs that call
again by the time the seller's answer gives, once, if the two clocks are less than a day apart. A seller could
name a false time and get a request signed for it. That request is good for nothing but its own gate, where the
seller does the counting anyway.

## What can stop a withdrawal

The contract is written so that nothing it exposes can stand between someone and their own balance.
`withdraw` and `withdrawRevenue` take no arguments, read no role, and never look at whether an API is
active or at any session. An open session's set-aside is not in the free balance, and `closeSession`
returns it, which anyone may call once the window is over.

Three things outside this code can still stop one. They are documented behaviour of contracts nobody
here controls, and pretending otherwise would be the wrong kind of confidence.

**Zama's ACL has a deny list and a pause.** Granting decryption rights reverts with `SenderDenied`
when the calling contract is on the deny list, and with `EnforcedPause` when the ACL is paused. The
deny list applies to the calling contract, so a denied buyer does not break the vault for everyone,
but a denied vault or a paused ACL stops every path that performs an FHE operation, withdrawals
included. `registerApi`, `updateApi` and `revokeSession` touch nothing encrypted and keep working.
We read the deny list as applying to the calling contract; Zama's ACL source is the authority.

**The confidential token has a blocklist, and can be configured to inherit the underlying token's.**
A blocked vault or a blocked account makes the transfer revert. This is the ordinary behaviour of a
regulated stablecoin wrapper. On the testnet wrapper NullFetch was deployed against, the underlying
selector is unset, so today only the wrapper's own list applies.

**The confidential token is owned, pausable and upgradeable.** This is the largest dependency in this
list and it was missing from it until a review caught the omission. The token at
`0xbD875FBC6048461f703691793049Da082CeF9e78` is an ERC-1967 proxy. Read on chain: its implementation
is `0xc2200ccdb8900a7678f0223528536332c2496795`, its owner is
`0xE3c1b892FfC56d7653c7F9c76Bc2D91AEe768d17`, and `paused()` is false today. That owner can call
`pause()`, after which every transfer reverts with `EnforcedPause` and no withdrawal succeeds, and
`upgradeToAndCall()`, which replaces the transfer path outright. The vault has no owner, no roles, no
pause and no upgrade path, and that is worth saying plainly: it is a statement about the vault, not
about the token it holds. A mainnet deployment inherits whatever the chosen token's owner can do.

**The chain meters homomorphic work per block.** One global budget is shared by every FHEVM contract
on the chain, and once a block is full further operations revert. A withdrawal costs about 967,000
units, so a full block delays it rather than locking it out, but one contract's traffic holding up
another's withdrawal for a block belongs in this list. The same contract can also gate FHE operations
behind an allowlist, which would stop every path rather than only withdrawals. Read on chain 97 on
2026-12-17: the per-block cap is 281,474,976,710,655, which is two to the forty-eighth minus one and
effectively no cap, and the allowlist is not activated, read with `isAllowlistActivated()`. Both are settable by whoever owns that
contract.

## Network privacy

Calls from the agent console, and from the agent demo in this repository, go through the Nym mixnet. The
buyer app can send its chain reads the same way with a switch that is off by default. The MCP server and the
helper send everything through it with `--route nym`, which is off by default too. Without it a seller sees the
address of the machine they run on. So does a program of your own that uses the client, unless you give it a routed
fetch.

What routing changes: the seller's server and the RPC provider see the address of a Nym exit gateway
instead of yours. The entry gateway sees your address but not where the traffic is going. The exit
sees which host was reached but not who reached it and not what was sent, because the connection is
encrypted end to end inside the tunnel.

What it does not change: anything on chain. A session's buyer address and which API it pays are
public whatever route the calls take. Routing changes who sees your network address. It changes
nothing about the ledger.

Two more things are not routed, and the app says so rather than hiding it. Transactions approved in a
browser wallet use the wallet's own connection, which the page cannot route. Calls to Zama's relayer
are not routed either: its client offers no way to supply a different fetch, and patching the global
one to force it would be a change made behind the user's back.

Routing has a cost. The first connection takes several seconds, every routed call is slower than a
direct one, and a routed call that times out on your side may still have been served and charged, so
nothing retries a paid call by itself.

### What a Routing Report proves

A run produces a report listing every flow, any direct connection observed, and a comparison
between the address an echo service saw directly and the one it saw through the mixnet. A PASS
means no direct connection of the observed class was seen during that run. It does not mean nothing
could have reached a routed host. The detector watches a specific set of outbound paths, and a path
it does not watch would not appear.

[docs/routing-report.json](routing-report.json) is a real one, made by the agent tools on
2026-12-28. Read it for what it says rather than for the PASS: the two addresses differed, the
routed one was an address Nym publishes as one of its nodes, though not as an active exit gateway, the demo
seller saw that same range, and no undeclared direct connection was made. It says nothing about mixing, nothing
about an observer watching both ends, and nothing about any run but that one. It is also self-attestation, with one exception: the operating system listed what the
program looked up and connected to, and none of our hosts was among it.

In the agent tools and the helper, `--route nym` also stops the program from opening a connection of its own to
anything but the machine it is on. Nym's client runs in a separate thread, which is the only part that may connect. That is a
guard against a mistake in our code and not a sandbox. It covers TCP connections, and code that set out to get round it
could.

In the browser, a leak guard wraps `fetch` and `XMLHttpRequest` and refuses a direct request to a
routed host rather than sending it. It does not see `WebSocket`, `sendBeacon` or `EventSource`, so
the agent console's content security policy is what covers those. The policy names no host for the
seller, which refuses `fetch`, `XMLHttpRequest`, `sendBeacon`, `EventSource`, images, scripts, forms
and frames alike. WebSockets are the exception, for the reason given next.

## Known gaps, not closed

**The agent console's policy allows `wss:` broadly.** Gateway hostnames come from the mixnet's
topology at runtime, so they cannot be listed in advance, and `wss:` matches every host including a
seller's. Page code that opened a WebSocket straight to a seller would reach it, and the leak guard
does not see WebSockets either. Nothing in the console opens one. That is a property of the code, not
of the policy, and it is stated here rather than claimed away.

**A buyer reaches a seller's API with the seller's key.** That is what a gate is for, and it means the list
of routes in `NF_ROUTES` is a security boundary for the seller. The gate will not start without one. It is
matched against the path that was signed, refuses paths that climb once an encoded slash is decoded, and
drops the headers known to make some server act on a different path or method. An API with some other way to
turn an allowed request into a forbidden one, such as a `_method` field in the body, is outside what the
gate can see. The same goes for prices. A route costs what the list says under the other spellings that
servers commonly accept, and an API with a way of its own to reach a dear route through a cheap one is
something only its owner can know.

**Most headers are not signed.** The signature covers the seller's address, the session, the method, the path
with its query, the content type, the body, the time and the nonce. TLS protects the other headers on the way.
Whatever stands between the end of the TLS and the gate, such as the host's proxy, could change one, and the
gate would not notice. That cannot change the route or the price, which go by what was signed. An API that
acts on a header of its own, such as `Idempotency-Key` or a version number, takes it as it arrives.

**The seller's own API key is still a key.** An API that wants one gets it from the gate, which has it in its
settings. NullFetch does away with the key each buyer would hold, not with that one. Whoever breaks into the
seller's server can copy it and use the API at the seller's expense until the seller changes it. No buyer's
money depends on it. The gate itself never prints it or sends it to a buyer, but it does pass on what the API
answers, so a route that repeats the headers it was sent, as a debug page does, should not be on sale.

**By default, the seller's API cannot tell buyers apart.** The gate removes the session id, the signature
and the headers that proxies use to name an address, and every buyer arrives with the seller's own key. That
keeps a buyer from being tracked by the API behind the gate, or from posing as an internal address to it. It
also means that an API which stores anything for its callers will show one buyer what another left there,
and that it cannot rate limit one buyer. A seller can turn on `NF_IDENTIFY_BUYER`, which tells the API the
buyer's address and session number, and it is then the API's work to keep them apart. `/nf/info` says
whether it is on. The seller's gate can always tell sessions apart, because it has to count them.

**An x402 payment is public, and ends where it began.** A seller can also take x402 payments, one for each call.
Nothing about those is encrypted: the payer, the seller, the amount and the time are all on chain, and they say
how busy that seller is. It is off by default and `/nf/info` says whether it is on. Each payment buys one answer,
however often it is sent. The gate collects before it hands the answer over, so if it stops in between, or the
answer breaks off, the buyer has paid and has no session to have the charge given back to. If a payment was sent
and cannot be seen to land within 30 seconds, the buyer gets the answer and the seller carries the risk. A payer can also move their money away between the check and the
collection. They get no answer then, but the API has done the work. Payments
are sent with the settler's key, so a settler that has run out of tBNB can neither settle nor collect.

**An x402 wrapper pays in public by itself.** Code that wraps `fetch` for x402 answers any 402 by paying from the
wallet. `sessionFetch` in the client keeps one seller out of its reach: a session that has run out there throws,
where the wrapper would have gone on to pay in the open. An agent that calls a seller without it has no such
protection.

**The helper signs for anything on the same machine.** `npm run helper` gives a session to programs that
cannot sign, so every program that can open a connection on that machine can spend from it while it runs,
including those of other users of the machine. It listens on the loopback address only, and refuses any
request that names a host other than the machine itself or that a browser marks as its own, except to read
the prices. What a program there could take is what is left of one session's cap, at one seller. A session
key in a file or an environment variable is no safer from the same programs.

**An approval link can come from anyone.** `#/buyer?app=<address>` asks a buyer to give a budget to the
key at that address, and a stranger can send one with a key of theirs in it. The page fills in nothing but
the address: no API, no amount, no label. It says who would be able to spend, works out a short code from
the address, and keeps Approve off until the buyer ticks that their agent shows the same code. Someone who
ticks it without looking gives the stranger that budget, and what limits the loss is the cap, the expiry
and revoking. The code carries 60 bits, so making a key whose code matches another's takes about 2^60 tries.

**An agent that controls the buyer's browser can approve for itself.** The code and the tick protect a
buyer from a stranger's key. They do nothing against software that can read the page, tick the box and press
the wallet's button. The contract cannot tell whose hand signed. What helps is a wallet the agent cannot
reach, on another device or in a browser it does not control. The approve page says so, and the MCP server
tells the agent not to do it, which is a request and not a barrier.

**An agent holds its own key, in a file.** The MCP server keeps each key it makes in a folder that only its
user can open. An agent that can run commands is that user, so it can read the key and spend from the
budget without the server. The server's own limits, that it calls only listed APIs at a public https
address, never repeats a call that may have been served, passes on no header that looks like a credential, and keeps to `--max-call` and
`--max-day` when they are set, keep a careless agent out of trouble and do not hold a determined one. Those
two go by the seller's own price list. A seller that charges more than it lists is found out from its answer,
so the first such call gets through. The cap, the expiry and revoking do. The names, prices and
answers it passes on are written by strangers, and are marked that way.

**Anyone can open a session for anyone's key.** The vault does not ask the key. An agent would then make
calls that some other wallet pays for and can count, so the MCP server follows the first wallet that
approved a key and ignores any other, and `--wallet` names the one to accept from the start. Someone who
sees the link before its owner uses it can still be first. `status` names the wallet, and the owner sees no
session of theirs for the agent.

**The seen-nonce set lives in one process.** Two gate processes behind one hostname do not share it,
so running more than one instance needs a shared store before it is safe. A restart is handled: for
65 seconds after starting, a gate refuses requests with timestamps from before it started, because it
cannot know whether the process it replaced already served them. One thing is left. A clock that runs a few
seconds ahead of the gate's can stamp a request later than the restart itself. If the gate crashed just after
serving such a request, whoever saw it could send it once more, and it would be charged twice.

**An API owner chooses the settler, and can change it.** The settler can read the set-aside and
spending of sessions on that API. The owner sets that address when they list and can point it at
another one later, then re-grant it session by session. The address it replaced keeps what it was
already granted, because a grant cannot be taken back. Revoking the app is what ends the access that
matters, since it stops any further spending.

**Anyone can register a listing under any name and address, and the vault checks neither.** So someone
can copy a real provider: the same name, the same address, and themselves as the settler. The real
provider refuses the calls of a buyer who approves an app on the copy, because the session is not on its
listing, and whoever made the copy can settle the whole of what was set aside. The loss stops at that
cap. Nothing about this is fixed in the contract.

The app checks instead. Every gate says at `/nf/info` which listing it serves, on which chain and vault,
and only whoever runs that address can change the answer. A listing is confirmed when it names an address
and the address names it back. The Providers page shows confirmed listings and keeps the rest behind a
button, with those that give no description or no example call. That second rule helps a buyer choose. It is
no sign of an honest seller. The approve step refuses a listing whose address names a different one, and asks
the buyer to say they know whose it is when the address does not answer. `list_apis` in the agent tools leaves
out what is not confirmed, and the helper stops when the seller disowns the listing a session pays.

We tried it on 24 December 2026, on the vault before this one. Listing 11 there is a copy of the demo seller,
registered from another wallet in
[this transaction](https://testnet.bscscan.com/tx/0xf38cb68395a04faa387733a9bc5ccf9c9ba1612dda9e88b8e3c0a42d36713f1f).
The page kept it out of the list, the approve button stayed off, and the agent tools warned against it. It
is paused now.

What the check does not do:

- A lookalike address can confirm its own listing. So the address is the largest thing shown, in full, and
  in its plain spelling when it was written in another alphabet.
- It says who runs the address, not that they are honest or that the API is any good. A name is never
  shown as confirmed.
- Whoever takes over an address can change its answer. They would have the API and its buyers' calls too.
- The page's answer comes from the web app's own server, so it is worth as much as the page is. Anyone can
  repeat it by opening `/nf/info` at the address.
- What an API does, its limits and its example calls are the seller's own words, and nobody checks them. The page
  shows them in quotation marks or says whose they are. Agents read them too, marked as information and not
  instructions, which is no guarantee that an agent treats them so.
- "Answered in 240 ms" is about one free page at the seller's gate, timed once by the web app's server. A gate can be
  quick and the API behind it slow, or wrong.
- It covers the first 2,000 listings on the vault, which is as many as the app reads, and up to 500 different
  addresses among them. Listing costs only gas, so someone could fill those places. A seller who registers after
  2,000 would not be shown, and one whose address is past the 500 could not be confirmed.
- The vault does not enforce it. A program that opens a session by itself is warned by nothing.

The app also checks the scheme before making an endpoint clickable, since a `javascript:` or `data:` URL
in a page with a connected wallet would otherwise be a live link.

**A receipt proves what was answered, not that it was right.** It shows that this seller sent these bytes for this
request and charged this much. An API that answers with a wrong price signs the wrong price. Nothing on chain reads
a receipt, nobody decides who is right, and a refund happens only if the seller chooses to pay one. So a receipt is
evidence, for the seller or for whoever else you show it to. Four things to know:

- A seller can refuse to give one, or run a gate that has none. `/nf/info` says whether it does, so ask for one
  early if you will need them. The gate keeps what it needs for ten minutes, in memory, so a restart loses it.
- Showing someone a receipt shows them what you asked, when, which session you used and what it had cost by then. The
  session leads to your wallet's address on chain.
- It is checked against the key the listing settles with now. An owner can change that key, and an old receipt then
  no longer matches it.
- The same receipt can be sent twice. The chain shows that a session was refunded and not what for, so the seller
  has to keep count.

**A daily limit goes by when usage is settled.** The chain does not know when a call was made, so what an app uses
just before midnight UTC can be charged to the next day, and then there is less left of that day. It never works the
other way: no day is charged past its limit, whatever the app or the seller says. What a day leaves unused does not
carry over.

**An app learns its own limit.** Whoever holds a session key can spend until the gate refuses, and
the price of each call is public, so they learn the cap, or the daily limit, to within one call. Any metered service tells the
party using it where its limit is.

**Settlement timing narrows a guess.** Each batch names which sessions had usage. With a public price
per call and a settlement triggered by amount, someone counting a session's settlements can bound its
spending to within one batch. Padding every batch to a fixed size and schedule would fix this and
costs more homomorphic work than this design has.

**Wrapping in and out is public.** Amounts are private while they stay in the confidential token. The
conversion in and the conversion out are both public, so anyone watching both ends of one address
learns the total that passed through in between. With one buyer and one seller, each reconstructs the
other. Leaving a balance wrapped is what keeps it private.

**Tokens sent any other way are lost.** The confidential token sent to the vault outside the deposit
path is not credited to anyone and cannot be swept out. There is no recovery function, because a
recovery function is a privileged function.

**Revoking is not instant.** The gate looks at the chain every three seconds, so it stops serving an app a
few seconds after the revoke lands. If it cannot read the chain, or its RPC endpoint is stuck on an old
block, it takes no paid calls at all once the newest block it has read is a minute old, because by then it
could be serving an app that was revoked. Calls it served before that are charged, and a stream that is
already open is not cut off.

That is how the published gate behaves. The vault does not hold a seller to it: it accepts a settlement until
the grace window ends, whenever the calls in it were made, so a seller who runs changed code could go on
counting. The most they can take is what is left of the set-aside, and of the daily limit for each day it goes on.

## What is tested, and what is not

Twelve invariants are enforced by the test suites and by two scanners that run in CI. They are
numbered here because the contract source and the live attack record both cite them by number.

| Id  | What it says                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------- |
| I1  | The vault always holds at least what it owes.                                                                       |
| I2  | Spending never exceeds a session's set-aside, and no UTC day is charged past its daily limit.                       |
| I3  | A set-aside is exactly the smaller of the cap and the balance at the time it is taken.                              |
| I4  | Decryption rights match the table in [confidentiality.md](confidentiality.md) and nothing more.                     |
| I5  | No plaintext amount appears in any event, parameter, return value or storage slot, except the per-call price.       |
| I6  | Settlement stops at the end of the grace window, and a close refunds the remainder once and only once.              |
| I7  | No function, role or parameter can block a withdrawal.                                                              |
| I8  | Only an API's settler can settle its sessions, only its owner can change it, and only a buyer can revoke their own. |
| I9  | The gate refuses bad signatures, stale timestamps and reused nonces.                                                |
| I10 | Nothing branches on an encrypted value.                                                                             |
| I11 | A session key maps to at most one open session per buyer and API.                                                   |
| I12 | In routed mode nothing reaches a routed host directly.                                                              |

A passing suite says the tests ran, not that they would notice a break, so the six invariants with
money or access behind them were checked by breaking them. The clamp that keeps spending inside a
set-aside, the rule that a set-aside is the smaller of the cap and the balance, the end of the
settlement window, the one-open-session-per-key guard, the grant that lets a buyer read their own
spending, and the refund arithmetic on close were each altered in turn, and in every case the suite
failed and named the fault. Removing the clamp, for example, charged 18,446,744,073,709,551,615,
which is the wrap that the saturating subtraction exists to prevent. Ten lines of the daily limit and of refunds were
broken the same way. One of those got through at first, a new settler who was not given the daily limit, and there is a
test for it now.

Those mutations were run against a test harness. The same invariants were then attacked on the deployed
vault itself: 29 attacks, 24 of them mined as real transactions on BNB Smart Chain testnet, each keyed to
the invariant it tries to break and each linked to its receipt. None got through, and the vault's public
state was identical before and after. The record is in [live-attacks.md](live-attacks.md). Rebuilding it
needs the project's own buyer and seller keys, so it is a record to read rather than a command to run.

What is not covered: the contract has not been audited. The figures in `docs/gas-and-fhe-costs.md`
come from testnet. There is a workflow that can test the network privacy claims against the mixnet,
outside CI because a mixnet route cannot be made deterministic.
[network-privacy.md](network-privacy.md) has what its runs showed and what a report of this kind cannot tell you.

Reporting a problem: open an issue in this repository. Do not include a session string, a private key
or a signed request in it.
