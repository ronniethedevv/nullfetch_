# NullFetch

Confidential prepaid access for APIs and agents on BNB Chain.

A buyer funds an account once, approves an app for a spending limit, and the app calls a paid API
with a signed session instead of an API key. The seller meters usage and settles on chain in
batches. Every amount is encrypted: the balance, the limit, the spending so far, and the seller's
revenue. The chain enforces that an app cannot spend past its limit without anyone learning what
that limit is.

## Live

| What                 | Where                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Vault, BSC testnet   | [`0x56A6528275d0428A5DcaaBD1B0BCf5164D310EF5`](https://testnet.bscscan.com/address/0x56A6528275d0428A5DcaaBD1B0BCf5164D310EF5) |
| Confidential token   | [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |
| Underlying test USDC | [`0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`](https://testnet.bscscan.com/address/0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC) |
| Verified source      | [Sourcify, exact match](https://repo.sourcify.dev/97/0x56A6528275d0428A5DcaaBD1B0BCf5164D310EF5)                               |

The vault has no owner, no roles, no pause and no upgrade path. Its constructor stores one
immutable address, the token.

## The problem

Paying for an API today means holding its key. The key is a bearer token with no limit on it: it
sits in an environment variable, in a config file, in a container image, in a CI log. Anyone who
reads it can spend the whole account. Rotating it means finding every copy.

Giving a key to an agent makes that worse. The agent runs unattended, often on someone else's
machine, and the only cap on what it can spend is whatever the seller's dashboard allows for the
account as a whole.

The seller's side is no better. Prepaid credit means the seller holds customer money and the
customer trusts them to count honestly. Postpaid means the seller carries the default risk. Either
way both sides can see exactly what the other is doing: the seller learns every customer's budget
and usage, and the customer has no way to check the meter.

## How it works

1. **Deposit.** A buyer wraps test USDC into the confidential token, then moves it into the vault.
   The amount inside the vault is encrypted. The buyer can decrypt their own balance; nobody else
   can.
2. **Approve an app.** The buyer picks a listing, a spending cap and an expiry. The vault sets aside
   the smaller of the cap and the balance, and hands back a session string. That string is shown
   once.
3. **Use it.** The app signs each request with the session key and sends it to the seller's gate.
   No API key exists to leak. The gate verifies the signature, checks the session is live, meters
   the call and forwards it upstream.
4. **Settle.** The gate batches each session's running total and submits them encrypted. The chain
   charges the difference from what it already recorded, clamped to what is left of the set-aside,
   so a resubmitted batch charges nothing and an over-reported total charges only what is there.
5. **Revoke.** The buyer revokes. The gate stops serving within one poll interval. After the grace
   window anyone can close the session, and the unspent remainder goes back to the buyer.
6. **Withdraw.** Buyer or seller withdraws whenever they like. Nothing in the contract can stop it.

```
   buyer                     seller's gate                 chain
     |                            |                          |
     |-- deposit ---------------------------------------->   | encrypted balance
     |-- approve an app --------------------------------->   | encrypted set-aside
     |                            |                          |
   app --- signed request ---->   |                          |
     |     <---- answer --------  | meters locally           |
     |                            |                          |
     |                            |-- settle (batch) ---->   | encrypted spending
     |                            |                          |
     |-- revoke ----------------------------------------->   |
     |                            |   close after grace      | remainder refunded
```

## Who can see what

| Value                       | Who the contract lets read it |
| --------------------------- | ----------------------------- |
| A buyer's balance           | the buyer                     |
| A session's set-aside       | the buyer, the API's settler  |
| A session's spending so far | the buyer, the API's settler  |
| A seller's revenue          | that seller                   |

Nobody else is ever granted anything: not NullFetch, not the deployer, not an administrator, not
another buyer, not another seller. There is no administrator to grant to.

Public, whatever else is true: every address that interacts, which buyer opened a session on which
listing and when, each listing's name, URL and per-call price, the fact and timing of every deposit,
settlement and withdrawal, and the number of sessions in each settlement batch. No event carries an
amount.

The table bounds who the contract lets in, not where a number ends up. Anyone holding a decryption
right can pass it on. See [docs/confidentiality.md](docs/confidentiality.md) for how that is
enforced, and for why a handle derived the same way in two places is the same handle with the same
access list.

## Network privacy

Encryption hides the amounts. It does nothing about who is asking. Without something in front of it
the seller's gate sees the caller's address on every request, and the RPC provider sees which
address reads which wallet. The agent demo and the agent console route both through the Nym mixnet,
so the destination sees an exit gateway instead.

Routed mode fails closed. If the tunnel is not up the request is not sent, with no fallback to a
direct connection under any timeout. A run can produce a Routing Report, which compares the source
address the destination saw against the one a direct call shows, looks that address up in Nym's
published exit set, and records every direct connection made during the run.

What it does not do is hide anything on chain. A session's buyer and the listing it pays are public
whatever route the calls take. There is no live report in this repository yet, and every latency
figure in the docs is Nym's own published figure rather than a measurement of ours.
[docs/network-privacy.md](docs/network-privacy.md) has the report's schema, the three checks, and a
section saying exactly what is missing.

## For sellers

The gate is a Node request handler. It mounts on a bare `http.createServer` or on Express.

```ts
import { createGate, createRequestHandler } from "@nullfetch/gate";

const gate = await createGate({
  chainId: 97,
  vault: "0x56A6528275d0428A5DcaaBD1B0BCf5164D310EF5",
  apiId: 1n,
  publicOrigin: "https://api.example.com",
  upstreamUrl: "http://127.0.0.1:8545",
  sessions,
  statePath: "./gate-state.json",
});

app.use(createRequestHandler(gate));
```

`sessions` is a source of session records, normally `createChainSessionSource`, which reads the
vault's events and decrypts the figures the settler is allowed to read. Settlement runs as its own
loop, `createSettlementLoop`, which batches and submits. `apps/demo-rpc` is a complete working
seller in about 160 lines.

`apps/demo-rpc/Dockerfile` builds the whole thing as an image, and
[docs/deploying.md](docs/deploying.md) covers the settings that catch people: the origin the gate
compares byte for byte, the loopback default that a container has to change, and the state file
that holds metered usage and wants a volume.

Two things a seller does not have to do: store anything per customer beyond the gate's own state
file, or accept any risk from routed traffic. One thing a seller must not do: rate limit or block
by network address, because many unrelated callers share a few Nym exit addresses.

## For buyers and agents

A buyer approves an app in the web app and copies the session string once. The string reaches a
process through an environment variable or standard input, never a command-line argument, because
arguments are visible to every process on the machine.

```ts
import { createNullFetchClient } from "@nullfetch/client";

const session = process.env.NULLFETCH_SESSION;
if (session === undefined) throw new Error("NULLFETCH_SESSION is not set.");

const client = createNullFetchClient({
  session,
  chainId: 97,
  vault: "0x56A6528275d0428A5DcaaBD1B0BCf5164D310EF5",
});

const response = await client.fetch("https://api.example.com/rpc", {
  method: "POST",
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
});
```

Each request is signed over its origin, chain id, vault, session, method, canonical path and body,
and carries a timestamp and a nonce. A signature is good for one request, at one hostname, for up
to a minute.

To route through the mixnet, pass a routed fetch:

```ts
import { createNymFetch, createTunnel } from "@nullfetch/nym";

const tunnel = createTunnel();
const client = createNullFetchClient({
  session,
  chainId: 97,
  vault: "0x56A6528275d0428A5DcaaBD1B0BCf5164D310EF5",
  fetch: createNymFetch(tunnel),
  routed: true,
});
```

The client never retries a paid call. Aborting does not cancel a request already inside the tunnel,
so the gate may have served and metered it either way. Whether to repeat it belongs to whoever is
paying.

## Security and limits

[docs/threat-model.md](docs/threat-model.md) is the honest version: what is public whatever else is
true, what you are trusting, what an attacker gets at each level of access, what can stop a
withdrawal, and the gaps that are not closed.

The short list of what is not closed. The contract has not been audited. The agent console's policy
has to allow WebSockets broadly, because gateway hostnames come from the topology at runtime;
nothing in the console opens one, but that is a property of the code rather than of the policy. An
API owner picks the settler key and can repoint it, and a key that held a grant keeps it. The gate's
nonce set lives in one process, so two instances behind a load balancer would each accept a replay
the other had seen. An app learns its own limit by spending until the gate refuses. Wrapping and
unwrapping the token are public amounts. Revoking takes effect within one poll interval, not
instantly.

Zama's access control list and the token's own blocklists sit outside this code and can both stop a
transfer. That is in the threat model, not in a claim that withdrawals cannot be blocked at all.

This runs on testnet. [docs/mainnet.md](docs/mainnet.md) is what stands between here and BSC mainnet:
what carries over unchanged, what does not, what an audit should attack first, and why there is
nothing on BSC mainnet for the vault to hold yet.

## What it costs

A paid request touches no chain at all: the gate verifies a signature and meters locally. The chain
is involved three times, when a buyer deposits, when they approve an app, and when the seller
settles, and settlement is one transaction for a whole batch of sessions rather than one per call.

Measured on BSC testnet against the deployed vault: a deposit is about 1.03 million gas, approving
an app about 760,000, and settling about 578,000. A whole run from registering a listing to both
parties withdrawing is 3.92 million. At the 0.1 gwei those transactions were mined at, that is
about 0.0004 tBNB, which says more about a quiet testnet than about mainnet.
[docs/gas-and-fhe-costs.md](docs/gas-and-fhe-costs.md) has every figure, the HCU budget that sets
the batch size at 12, and why the second run is cheaper than the first.

## Run it yourself

Node 22.17 or later, and Foundry.

```bash
npm install
```

```bash
npm test
```

```bash
npm run test:contracts
```

```bash
npm run dev:web
```

475 TypeScript tests and 149 contract tests. Both run with no network: the one test that wants a
testnet RPC skips itself unless `BNB_SMART_CHAIN_TESTNET_RPC_URL` is set. Two scanners run in CI
alongside them, one failing the build on any plaintext amount in a public parameter, return value,
event field or struct member except the price, and one walking the Solidity syntax tree for
branching on a revealed value.

To run the whole thing locally, start the demo seller with `npm run dev:demo-rpc` and the agent with
`npm run agent`. To deploy, set the environment variables listed in `.env.example` and run
`npm run deploy:testnet`, then `npm run verify:testnet`.

## Prior work

NullFetch v1 (github.com/ronniethedevv/private-api-market) was built for Zama's Builder Program
Season 3 on Sepolia. It verified encrypted API keys with on-chain attestations. This version is a
new codebase written during the hackathon: the vault contract with encrypted balances and
set-asides, signed sessions, encrypted batch settlement, the gate and client packages, Nym routing
with the Routing Report, and the web app.

## License

MIT.
