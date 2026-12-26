# Taking this to BSC mainnet

NullFetch runs on BNB Smart Chain testnet. It has not been deployed to mainnet and it has not been
audited. This document is what we know about the distance between the two, written while the testnet
deployment was live so the facts could be checked rather than guessed.

Three of the facts below were read from BNB Smart Chain mainnet directly. Everything else is marked
as read from the protocol documentation at the version we build against, or as a judgement call.

## What carries over unchanged

The contract. `NullFetchVault` inherits `ZamaBscConfig`, which covers BNB Chain (56), BNB Chain
testnet (97) and the local chain (31337) from the same source file, which is how the Foundry suite
runs at all. Deploying on mainnet needs no change to the contract, and no
second configuration to keep in step. On any chain outside that config the constructor reverts with
`ZamaProtocolUnsupported`, which is the failure you want: loud, and at deploy time.

The batch size. `MAX_BATCH` is 12, and that number comes from the FHE compute limits rather than from
gas. Those limits are set per chain by the protocol's `HCULimit` contract, so a mainnet with tighter
limits would mean a smaller batch and a different settlement shape. They are not tighter. Read on
2026-12-22 from the mainnet `HCULimit` at `0x583C297C7A03F2Ed75fA66116CE4765CCe5A4A27` and the
testnet one at `0x7bDfa66E82659de3e47C6bc69E97B82f7142441E`:

| Limit                     | BSC mainnet (56)    | BSC testnet (97)    |
| ------------------------- | ------------------- | ------------------- |
| `getMaxHCUPerTx`          | 20,000,000          | 20,000,000          |
| `getMaxHCUDepthPerTx`     | 5,000,000           | 5,000,000           |
| `getGlobalHCUCapPerBlock` | 281,474,976,710,655 | 281,474,976,710,655 |

Identical. The HCU budget in [docs/gas-and-fhe-costs.md](gas-and-fhe-costs.md) and the batch size it
sets both hold on mainnet. That read also confirms the FHEVM protocol contracts answer on chain 56.

Gas should be close, since the work is the same. What it comes to in money is the next section.

## What it would cost

On 26 December 2026 gas on BSC mainnet was 0.05 gwei, and Chainlink's feed there had BNB at 461 dollars. At those
prices the gas measured on testnet comes to this:

| Step                           | Paid by    | Gas       | Cost      | In calls at $0.001 |
| ------------------------------ | ---------- | --------- | --------- | ------------------ |
| A deposit                      | the buyer  | 1,034,227 | 2.4 cents | 24                 |
| Approving an app               | the buyer  | 942,894   | 2.2 cents | 22                 |
| A withdrawal                   | the buyer  | 491,791   | 1.1 cents | 11                 |
| Settling one session           | the seller | 541,444   | 1.2 cents | 12                 |
| The same, first time that day  | the seller | 659,149   | 1.5 cents | 15                 |
| Settling twelve together, each | the seller | 260,924   | 0.6 cents | 6                  |
| The same, first time that day  | the seller | 398,944   | 0.9 cents | 9                  |

So an app that makes a handful of calls and is never used again costs more in gas than it spends. One that makes
thousands of calls does not notice.

**Settle about once an hour.** The gate settles every two minutes unless it is told otherwise, which suits a demo. On
mainnet a quiet seller would pay more for that than the calls bring in, and `NF_SETTLE_INTERVAL_MS=3600000` can cost as
little as a thirtieth of it. The buyers' money is already set aside, so waiting risks nothing as long as the state file
is kept, and the gate settles sooner by itself when a session was revoked or has little time left to be settled in.
Much longer than an hour is worse for buyers with a daily limit: what is settled after midnight UTC counts towards the
new day.

## What does not carry over

The client SDK has no preset for chain 56. `@zama-fhe/sdk` 3.9.2, the version this repo builds
against, exports chain presets for Ethereum (1), Polygon (137), Sepolia, Polygon Amoy, Hoodi, BNB
Smart Chain **testnet** (97), and the local chains. There is no BNB Smart Chain mainnet preset. This
is from the installed package's own type declarations, not from the documentation.

So the protocol is on chain 56 and the client library does not yet describe it. The web app and the
gate would both need a hand-written chain object carrying the mainnet ACL, KMS verifier, input
verifier and relayer, plus a `keyVerification` pointing at an Ethereum `KMSGeneration` contract,
because only a group's canonical chain holds one. That is a configuration object, not a rewrite, but
it is a configuration object full of addresses that must be right, and getting one wrong fails at
decryption rather than at startup. The honest move is to wait for the preset, or to check for a
newer SDK first.

The relayer needs an API key. The shared testnet relayer takes none. The Zama-hosted mainnet relayer
requires authentication, which means an operational credential in the web app's build and in the
gate's environment, and a dependency on an account that can be rate limited or suspended.

**There is no confidential stablecoin on BSC mainnet to hold.** This is the real gate, and it is not
ours to open. The vault takes one ERC-7984 token in its constructor and holds nothing else. On
testnet that token is a wrapper over a test USDC. The protocol's published confidential tokens are
on Ethereum and Polygon; the wrappers registry has built-in addresses for Ethereum, Polygon, Sepolia,
Hoodi and BNB Smart Chain testnet, and none for chain 56. Until a confidential stablecoin exists and
is registered on BSC mainnet, a mainnet NullFetch would either hold a token nobody has, or require us
to deploy and register a wrapper ourselves and ask buyers to trust it. Neither is a product. Check
the protocol's addresses page rather than this paragraph: it is the fact most likely to have changed.

The gate keeps its decryption permits in memory. The SDK's Node default is in-memory storage, so a
restart loses the permits. For most backends that means asking users to sign again. For the gate it
does not, because the settler signs its own permit with its own key and no human is involved, so a
restart costs one extra signature. Passing persistent storage is still the documented advice for a
long-running backend and would be worth doing before mainnet, but it is a tidying job, not a blocker.

## Before an audit

The contract is 21,965 bytes of runtime bytecode, of the 24,576 a contract may have, and one file. An auditor should be pointed at these
first, in roughly this order, because they are where the bugs were during development:

1. **Handle determinism.** Two values derived by the same operation on the same operands get the
   same handle, and the access list belongs to the handle. Twice during development that quietly
   merged two access lists and leaked a value to someone who should not have had it. The defences
   are in the comments around revenue accumulation and in the session accumulators. This is the first
   thing to attack, and the hardest to see by reading.
2. **The access surface.** Eleven `FHE.allow` calls to accounts, seven `allowThis`, three
   `allowTransient`, and no `makePubliclyDecryptable` anywhere. Every one of those eleven should be
   checked against the table in [docs/confidentiality.md](confidentiality.md). A twelfth would be
   a finding.
3. **Saturating arithmetic.** No bare `FHE.sub` on an encrypted pair, because it wraps to
   18,446,744,073,709,551,615 rather than reverting. Mutation testing confirmed the suite catches
   the wrap, but a reviewer should look for any new subtraction.
4. **Settlement bounds.** A settler is trusted to report usage and nothing more. It must not be able
   to charge beyond the set-aside, charge one UTC day past the daily limit, charge after `end + GRACE`, charge a session twice for the same
   total, or charge with a handle it was lent rather than one it encrypted. That last one is why an
   empty input proof is rejected.
5. **Withdrawals.** No function, role or parameter may stop a buyer or seller withdrawing their own
   balance. There is no owner, no pause and no upgrade path in this contract. The Zama ACL's own
   pause and deny list, and any blocklist on the underlying token, sit outside it and are in
   [docs/threat-model.md](threat-model.md).
6. **The registry is permissionless.** Anyone can register any name and endpoint. That is deliberate
   and documented, but an auditor should confirm no code path treats a listing as an endorsement. The
   check that tells a provider from a copy is in the app and the agent tools, not in the contract.

The suite is 179 contract tests. Six invariants, and ten lines of the daily limit and refunds, were checked by
breaking them one at a time and watching the tests fail. That is evidence the tests bite, not evidence the contract is correct.

## The settler key

Each API names a settler, and that account's key is in the gate's environment as
`SETTLER_PRIVATE_KEY`. It is not the only secret there. Beside it are the one that protects the gate's
decryption key, the address of the RPC endpoint, which often has a key in it, and the seller's own key
to the API behind the gate, if that API needs one. Whoever breaks into the server has all of them.
The last two are worth money to a thief and nothing on chain limits them. Give the gate keys of its
own for both, with a spending limit where the provider has one, and change them if the server is ever
in doubt.

What the settler key can do if stolen is bounded, and worth stating exactly, because the bound is
better than it first looks.

A stolen settler key can call `settle` for that API's sessions, and can decrypt the set-aside and
the spending of each of them. It cannot decrypt the owner's revenue total, which is granted to the
API owner and not to the settler. It cannot withdraw anything: `withdrawRevenue` pays the caller
their own revenue, and revenue is credited to `api.owner`. It cannot reach a buyer's balance beyond
the set-asides of that API's open sessions, and it cannot touch another API.

So the worst case is an attacker who drains the set-asides of one API's live sessions into the
seller's own revenue, and learns what those sessions spent. Unpleasant, and bounded by the set-asides
rather than by the buyers' balances.

Three things follow, and they are worth doing before mainnet rather than after:

1. **Keep the settler separate from the owner.** They can be the same address and the contract does
   not care. Keeping them apart is what makes the paragraph above true: the owner address holds the
   money and never has to be online, and the settler is online and holds no money. The two demo
   listings on testnet use one address for both, so the bound above does not hold for them. There, a
   stolen settler key is also the revenue holder's key.
2. **Rotate on suspicion.** `updateApi` changes the settler, and the owner calls it. Rotation is
   cheap and does not disturb open sessions, though `refreshAcl` is needed to grant the new settler
   access to sessions that were already open.
3. **Give it only gas.** The settler's funded balance should cover settlement transactions and
   nothing more.

A seller who settles for several APIs should use a different key for each, since the blast radius is
per API.

## What to watch

Settlement is the part that fails quietly, because a session that goes unsettled past `end + GRACE`
is revenue the seller cannot recover. Nothing on chain will tell anyone this happened.

| Watch                          | Because                                                                 |
| ------------------------------ | ----------------------------------------------------------------------- |
| Sessions nearing `end + GRACE` | After it, the vault skips the session and that revenue is gone.         |
| Settler balance                | A settler out of gas is a settler that silently stops.                  |
| Failed `settle` transactions   | A revert here means an unrecoverable loss if it is not retried in time. |
| `takingCalls` in the health    | `false` means the gate cannot see the chain and is refusing every call. |
| Relayer errors in the gate     | A new session is refused until Zama's network has decrypted its budget. |
| The gate's state file          | Losing it loses every call that was not settled yet.                    |

The last one is the one most likely to be got wrong on a first deployment, because container
filesystems are ephemeral by default. [docs/deploying.md](deploying.md) covers the volume.

## Disputes

A buyer who thinks an answer was wrong, or was charged for more than they used, has three things. Each answer says
what its call cost. A [receipt](threat-model.md#known-gaps-not-closed) has the seller's signature on what was
answered and charged, and on what the session had cost by then. And a seller can pay a buyer back from their revenue,
which is one press on the seller page.

What they do not have is a judge. The contract enforces that the seller's count never exceeds the set-aside or the
daily limit, never arrives late and never goes backwards. Inside those it takes the seller's word, and a refund is the
seller's to give. The limits bound the loss, which is why there is one for each app rather than for the account. A
buyer who distrusts a seller sets them lower.

Going further would mean settling only what the buyer's app has countersigned. The signed requests are already
there. The chain would have to check them, though, at a cost for each call, or trust someone to add them up. We have
not built it, and are not pretending it is nearly done.
