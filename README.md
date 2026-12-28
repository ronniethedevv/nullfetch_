# NullFetch

**Pay per API call. No account, no API key, no public record of how much you use.**

NullFetch is confidential prepaid access for APIs and agents on BNB Chain.

A buyer funds an account once, approves an app for a spending limit, with a second limit for each day if
they like, and the app calls a paid API with a signed session instead of an API key. The seller meters usage
and settles on chain in batches. The balance, the limits, the spending so far and the seller's revenue are all
encrypted. The price per call is public. Calls are not transactions, so anyone watching can see that a
session was settled, and not how many calls it made. The chain enforces that an app cannot spend past its limits without
those limits being published on chain.

![Approving an app. An agent asks for a budget with the code 68F6-FRE9-8V5D, and the buyer has ticked that their agent shows the same one. The provider, nullfetch-seller.fly.dev, is marked as confirmed by its own site. The app may spend 5 cUSDC in all and 0.5 in one day, for 7 days.](docs/images/approve.png)

Approving an agent on BSC testnet, with one of our test wallets. The buyer checks that the agent shows the
same code, sees that the provider's own site confirms the listing, and sets what it may spend. The limits are
encrypted in the browser before they are sent.

![The buyer's apps. The balance, and what each app has set aside, spent and left, are shown as dots.](docs/images/apps.png)

From then on the amounts are dots, until the buyer signs to read them.

## Live

| What                 | Where                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Web app              | [nullfetch-demo.vercel.app](https://nullfetch-demo.vercel.app)                                                                 |
| Providers            | [nullfetch-demo.vercel.app/#/providers](https://nullfetch-demo.vercel.app/#/providers), no wallet needed                       |
| Demo seller          | [nullfetch-seller.fly.dev](https://nullfetch-seller.fly.dev/nf/info), listing 1                                                |
| Vault, BSC testnet   | [`0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F`](https://testnet.bscscan.com/address/0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F) |
| Confidential token   | [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |
| Underlying test USDC | [`0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`](https://testnet.bscscan.com/address/0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC) |
| Verified source      | [Sourcify, exact match](https://repo.sourcify.dev/97/0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F)                               |

The vault has no owner, no roles, no pause and no upgrade path. Its constructor stores one
immutable address, the token.

The web app reads the vault with no wallet connected. The Providers page works that way in full, and
the buyer and seller screens need a wallet to show anything of your own. A new wallet also needs a little test BNB
for the network's fees, and [BNB Chain gives it away](https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/)
through a Telegram bot and its Discord. Its web faucet wants 0.002 real BNB in the wallet first. The [agent console](https://nullfetch-demo.vercel.app/agent) runs without
a wallet.

The demo seller is a JSON-RPC endpoint for BSC testnet behind a gate, at 0.001 cUSDC a call. It is
listing 1. The ones after it are our own test runs, registered at addresses that nobody else can call.
Its prices are at [/nf/info](https://nullfetch-seller.fly.dev/nf/info), free to read. To pay it, open Providers,
choose it and press Approve an app, then paste the session string into the agent console, or use
[any of the other ways](#for-buyers-and-agents). It runs on one small machine
and settles every ten minutes, so revenue shows up a little after the calls do.

The vault was deployed on 25 December 2026. The one before it, at
[`0xA75A504Fa387087eb923911c954BEF3EfbA9B207`](https://testnet.bscscan.com/address/0xA75A504Fa387087eb923911c954BEF3EfbA9B207),
has no daily limits and no refunds, and a vault cannot be changed, so those needed a new one. Money in the old one can
still be withdrawn from it.

A new encrypted number can be read only once Zama's network has worked it out, even by the person it
belongs to. That takes seconds as a rule. From 24 to 25 December 2026 it took hours on this testnet
([Zama's report](https://status.zama.org/incident/1165879)). Until then the buyer page says "not ready yet" beside the number, a deposit stops before
anything is sent and asks you to try again, and the seller turns that session's calls away and charges
nothing. The page and the seller keep asking by themselves.

## For judges

Four ways in, depending on how much time you have. The first needs only a browser, and the second
only a terminal.

### One session, start to finish

One buyer paying one API on 25 December 2026, from test money to the app being closed. Every link
opens the transaction on the explorer, so you can see for yourself what it gives away. We can list
the hidden amounts too, because both wallets are ours. The vault lets nobody else read them.

| Step                                  | By     | What anyone can read                                   | What stays hidden                                        | Transaction                                                                                                       |
| ------------------------------------- | ------ | ------------------------------------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1. List an API                        | seller | its name, address, price and settler                   | nothing                                                  | [`0xcc9fd94a`](https://testnet.bscscan.com/tx/0xcc9fd94af8798d9e3ee65e38f4b9fdff68b35b910051a2ea8c33e078a670ce54) |
| 2. Mint test USDC                     | buyer  | 25 USDC                                                | nothing                                                  | [`0xf16510f0`](https://testnet.bscscan.com/tx/0xf16510f0ab3ef9eb559b11b805550c80ada2157914b3d8412af6e6a2ad8cd344) |
| 3. Allow the conversion               | buyer  | 10 USDC                                                | nothing                                                  | [`0x6572329f`](https://testnet.bscscan.com/tx/0x6572329f6ad100d26531f0032c8de1f7da139f18f122c4c570d8e8e5798731a7) |
| 4. Convert it to cUSDC                | buyer  | 10 USDC                                                | nothing                                                  | [`0x6d495583`](https://testnet.bscscan.com/tx/0x6d495583b8e5544f2a346230bedf576e6446f08244fb1fc49d1f6cdb9761d61b) |
| 5. Deposit                            | buyer  | that the buyer deposited                               | 1 cUSDC                                                  | [`0x98d8ef88`](https://testnet.bscscan.com/tx/0x98d8ef88535fc92eb6b0508f221ceded691bac4b0688087764a900d004ad6201) |
| 6. Approve an app                     | buyer  | the app's address, the API, the price and the end date | a limit of 0.005 cUSDC, and that there is none for a day | [`0xf93120d2`](https://testnet.bscscan.com/tx/0xf93120d24266050bb0981ddf485a147a1c3400bac2c53969c02a6c14790db79a) |
| 7. Five calls paid, the sixth refused | app    | nothing, because no transaction is sent                | five calls at 0.001 cUSDC                                | none                                                                                                              |
| 8. Settle                             | seller | that session 1 had usage                               | 0.005 cUSDC                                              | [`0x19f6e7ef`](https://testnet.bscscan.com/tx/0x19f6e7ef53b7968bac54705efbc009219c3356fada93ced8335b3cb2b8adbdc2) |
| 9. Withdraw                           | buyer  | that the buyer withdrew                                | 0.995 cUSDC                                              | [`0xfe654c69`](https://testnet.bscscan.com/tx/0xfe654c690cafa2df686242074c363bec40745826c53ca6030a273f2898730e68) |
| 10. Withdraw revenue                  | seller | that the seller withdrew                               | 0.005 cUSDC                                              | [`0xffe2cff5`](https://testnet.bscscan.com/tx/0xffe2cff5e02f648f5c9254bfa94698506979721cec8ac1b88d6c940e02eb8e4f) |
| 11. Revoke the app                    | buyer  | that session 1 was revoked                             | nothing                                                  | [`0x8183de35`](https://testnet.bscscan.com/tx/0x8183de35859d3382094fcaaaa9b341192c2e070ac67194cabd28e174a9d654ad) |
| 12. Return what is left               | buyer  | that session 1 was closed                              | 0 cUSDC, because the app had spent it all                | [`0xa38e8a97`](https://testnet.bscscan.com/tx/0xa38e8a97d85ad3561b6eb791d0dab4357e1c83c4954812dde2967482c1fda2f1) |

More from the same vault:

- **A limit for each day.** The buyer [approved an app](https://testnet.bscscan.com/tx/0xfd35cd551969642043e9074750c642a7a333273cbfae7bbc808ca85f627dada2)
  for 0.01 cUSDC in all and at most 0.003 a day. It made three calls, the fourth was refused, and the seller
  [settled three](https://testnet.bscscan.com/tx/0x2eb43c49ac96f3f116c170cd3e7e71e3adcc4b31e448301beedb07d2e770f814). The first link looks like step 6: nobody can
  tell from it that there is a daily limit.
- **A refund.** The app kept a [receipt](#receipts-and-refunds) for one of those calls. The seller page checked it, and
  the seller [gave the 0.001 back](https://testnet.bscscan.com/tx/0x86047b97c9117a175f13bf1331cf5885a4677d295293d98baed1b4e9462d11bd). The chain shows which session was
  refunded and not how much.
- **The hosted seller** [settling by itself](https://testnet.bscscan.com/tx/0xd490d2b1539418d609c8650171c6402aad636cbcaf7ce60ca5b4afe2fb9baa6e), eight minutes after an agent paid it
  for three calls. That agent had the same daily limit, and had used it up. Seven minutes after midnight UTC it could make
  three more calls and not a fourth, and the seller [settled them](https://testnet.bscscan.com/tx/0xa35ffbf3ff7750ef49f87bc517fd944d7dbecd2634996c420cebd0905e8ab80d).
  The limit had filled up by itself.
- **A crash, and a full batch.** Twelve apps made 94 paid calls to a gate, and then it was killed. Started again, it
  [settled all twelve in one transaction](https://testnet.bscscan.com/tx/0xb46efd7f3410aa1d9eab9725783fbbe2b1af3e9917bdaca56d88f2d3c7815e1d),
  for exactly the totals it had signed in their receipts.
- **A call through the Nym mixnet**, sent from the live agent console, paid for and
  [settled](https://testnet.bscscan.com/tx/0xd064c728f26076d124e1f16677e03cb314602ccb4546023663d117b6206b2e44). An agent's tools
  made ten more, five of them through the mixnet, and the seller [settled the ten](https://testnet.bscscan.com/tx/0x5038cd2d29510d68f7f83288e6d3823036f1d77705e5238a9d7f47f8d13f73af).
- **Attacks the vault refused**, 24 of them, each with its transaction, in [docs/live-attacks.md](docs/live-attacks.md).

From the vault before it, which worked the same way for all of these:

- **A limit that was never used.** [Closing session 4](https://testnet.bscscan.com/tx/0xdd2ba8c7b3eac1fee8c68752f521865aec0c02edf9ca9d263255283031576fb2)
  gave the buyer all 0.02 cUSDC back, and they [withdrew it](https://testnet.bscscan.com/tx/0x8f213e32c5abacf079701f63fd03119652b1ff55844f5577c83c3daecf28a23c).
- **A copied listing** that we [registered](https://testnet.bscscan.com/tx/0xf38cb68395a04faa387733a9bc5ccf9c9ba1612dda9e88b8e3c0a42d36713f1f)
  as a test. The app refused to approve it.

### Thirty seconds: read the live vault yourself

You need [Foundry](https://getfoundry.sh)'s `cast` and no keys. These calls only read. The outputs
below were read on 25 December 2026, with these exact commands against the deployed vault. The counts
only go up, so yours will be higher.

```sh
V=0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F
R=https://bsc-testnet-rpc.publicnode.com

cast call $V "token()(address)"        --rpc-url $R
cast call $V "MAX_BATCH()(uint256)"    --rpc-url $R
cast call $V "apiCount()(uint256)"     --rpc-url $R
cast call $V "sessionCount()(uint256)" --rpc-url $R
cast call $V "batchCount(uint256)(uint256)" 2 --rpc-url $R
```

```text
0xbD875FBC6048461f703691793049Da082CeF9e78
12
3
2
2
```

Three APIs registered, two sessions opened, two settlement batches closed against the second API. The
batch size of 12 is not a gas choice: the FHE compute limit allows 15, and 12 keeps a fifth of the
budget spare. [docs/gas-and-fhe-costs.md](docs/gas-and-fhe-costs.md) shows the arithmetic.

Now the two reads that are the whole point of the project. The same account, in the public token and
in the vault:

```sh
B=0x558dE301eAf2E06f8e3E96723b09d19560A93837

cast call 0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC "balanceOf(address)(uint256)" $B --rpc-url $R
cast call $V "confidentialBalanceOf(address)(bytes32)" $B --rpc-url $R
```

```text
303924000 [3.039e8]
0xf010fa4c316ab30ac84e87ac5147175695240ba5b0ff00000000000000610500
```

The first is a plain ERC-20 balance: 303.924 test USDC, readable by anyone. The second is this buyer's
balance inside the vault, and it is a handle, not a number. Nobody the contract names can turn it
into an amount without that buyer's signed permission, and the contract names only that buyer. A
threshold of Zama's KMS nodes can, which is how the protocol works and not something this design
removes; [docs/threat-model.md](docs/threat-model.md) says so. The seller's revenue reads the same
way, and so does every set-aside and every running total.

One read that is meant to be public:

```sh
cast call $V "getApi(uint256)((address,address,uint64,bool,string,string))" 1 --rpc-url $R
```

```text
(0xBfaB70789367F3eF5f9cBE84608b8f62Af557614, 0xBfaB70789367F3eF5f9cBE84608b8f62Af557614, 1000, true, "NullFetch demo RPC", "https://nullfetch-seller.fly.dev/rpc")
```

The price of one call, 1000 base units, is public by design: a buyer has to know what they are
agreeing to pay. It is the only money value in the vault that is not encrypted. The registry is
permissionless, so anyone may register any name and endpoint. The app does not take a listing at its word:
[it asks the address](#telling-a-provider-from-a-copy).

### Five minutes: run the tests

No network, no keys, no testnet funds. Run on Node v22.23.5, npm 10.9.9 and forge 1.7.1:

```sh
git clone https://github.com/ronniethedevv/nullfetch_.git
cd nullfetch_
npm ci
npm test
npm run test:contracts
```

`npm test` prints one `Tests` line per workspace, which on this commit read 106, 416, 118, 26, 19, 63, 88 and 315, for 1,151 in all. `npm run test:contracts` ends with:

```text
Ran 17 test suites: 172 tests passed, 0 failed, 7 skipped (179 total tests)
```

The seven that skip are the fork tests. They print the reason and run only when
`BNB_SMART_CHAIN_TESTNET_RPC_URL` is set; with it set the line reads 179 passed and 0 skipped, but
that run reaches chain 97 and is no longer the no-network path. Elapsed times will not match.

1,151 TypeScript tests and 179 contract tests. What they do not cover: on the path above, nothing
touches a live network, a wallet, or the Zama relayer. The chain side is covered by the
[receipts above](#one-session-start-to-finish) and the attacks below.

The rules were not only tested, they were checked by breaking them: six invariants, and later ten lines of the
daily limit and refunds, were changed in the contract one at a time, and the suite fails for every one. The list is in
[docs/threat-model.md](docs/threat-model.md).

### Attacks against the live vault

Tests prove the contract refuses things in a test harness. [docs/live-attacks.md](docs/live-attacks.md)
shows it refusing them on chain. Twenty-nine attacks were aimed at the deployed vault, each one keyed
to the invariant it tries to break: settling an API you do not settle for, revoking a buyer's session as
the seller being paid, replaying a revoke to push a session's end out, opening a second session on a live
key, settling a batch of thirteen, settling with an empty proof so a lent handle would pass as a metered
total, paying yourself a refund out of a seller's revenue, withdrawing money that was never deposited.

Twenty-four were mined as real transactions, so every row carries a link and you can read the revert
yourself. The other five are attacks by an account with no part in the system, simulated from an address
nobody holds, which is why they need no key. The summary line is the one that matters:

```text
Attacks: 29. Mined as real transactions: 24. Simulated only: 5.
Broke a rule: 0. Refused for another reason than expected: 0.
Gas spent on the mined attacks: 691,468.
```

The run also reads the vault's public state before and after and reports whether anything moved. Nothing
did. Rebuild the whole file with `node scripts/attack-testnet.mjs --send`, or simulate every attack and
send nothing by leaving off the flag.

### The rest: run the whole loop

[Run it yourself](#run-it-yourself) at the end of this file starts the web app and the demo seller
locally against the live testnet vault.

### How this maps to the judging criteria

| Criterion              | What it asks                                                 | Where to see it                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Use case               | What becomes possible when financial data stays confidential | [The problem](#the-problem). Prepaid API billing on chain is unusable in the clear, because it publishes every customer's spending and every seller's revenue. The handle you read above is what makes it work.                                                                                                                                |
| Confidentiality design | What stays encrypted and who can decrypt it                  | [Who can see what](#who-can-see-what) and [docs/confidentiality.md](docs/confidentiality.md): the six encrypted values, the nine public events, the counted access surface (11 account grants, 0 public decryptions), and the two leaks handle determinism caused during development. Then [docs/network-privacy.md](docs/network-privacy.md). |
| Functionality          | The full application on BSC testnet                          | [One session, start to finish](#one-session-start-to-finish): every step on the live vault, each with its transaction.                                                                                                                                                                                                                         |
| User experience        | Encrypted state that is straightforward to use               | [For buyers and agents](#for-buyers-and-agents) and [For sellers](#for-sellers). One signature shows your numbers for a day, approve and revoke are one screen each, balances never expire, and a seller puts one process in front of the API they have.                                                                                       |
| Mainnet readiness      | Clean, tested, documented code and a path to production      | The test run above, CI on every commit, [docs/gas-and-fhe-costs.md](docs/gas-and-fhe-costs.md), and [docs/mainnet.md](docs/mainnet.md), which says plainly what is not ready and why one blocker is not ours to clear.                                                                                                                         |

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

Paying on chain removes the key and the account, and in the open it adds a new problem. The amounts are
there for anyone to read. Hiding the amounts is not enough by itself: if every call is a payment, the
payments can be counted, the price is known, and together they give the bill away. So here the calls
stay off the chain, and what they add up to is settled encrypted.

## How it works

1. **Deposit.** A buyer wraps test USDC into the confidential token, then moves it into the vault.
   The amount inside the vault is encrypted. The buyer can decrypt their own balance; nobody else
   can.
2. **Approve an app.** The buyer picks a provider, a spending cap and an expiry, and if they like the most it
   may spend in one day. The vault sets aside
   the smaller of the cap and the balance, and hands back a session string. That string is shown
   once.
3. **Use it.** The app signs each request with the session key and sends it to the seller's gate.
   The app holds no API key that could leak. The gate verifies the signature, checks the session is
   live, meters the call and forwards it upstream, with the seller's own key if the API wants one.
4. **Settle.** The gate batches each session's running total and submits them encrypted. The chain
   charges the difference from what it already recorded, clamped to what is left of the set-aside and of the
   daily limit, so a resubmitted batch charges nothing and an over-reported total charges only what is there.
   A daily limit fills up again at midnight UTC, by itself.
5. **Revoke.** The buyer revokes. The gate sees that on chain a few seconds later and stops serving
   the app. After the grace window anyone can close the session, and the unspent remainder goes back
   to the buyer.
6. **Withdraw.** Buyer or seller withdraws their free balance whenever they like. Nothing in the
   contract can stop it. A set-aside committed to a live session comes back when the session closes.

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

### Telling a provider from a copy

Anyone can register a listing under any name and address, and the vault checks neither. So someone can
copy a real provider's listing and name themselves as the one who gets paid. The real provider then
refuses the buyer's calls, and the copier can settle everything the buyer set aside.

The app catches this by asking the address. Every gate says at `/nf/info` which listing it serves, and
only whoever runs that address can change the answer. When the listing names the address and the address
names the listing, the listing is confirmed. A copy fails, because the real address names the real one.

- **Providers** shows confirmed listings by web address, with what each does and costs. Each has a page of its
  own with its routes, limits and example calls. The rest are behind a button.
- **To be on that list** a seller also has to say what the API does and give one example call. The page checks this by
  itself, so nobody approves a listing. One without them can still be found and approved.
- **Approving** a copy is refused. A listing that is only unconfirmed needs a tick to say you know whose
  it is.
- **The agent tools and the helper** make the same check.

![A provider's page: its address, marked as confirmed by the site itself, then the price of a call, how fast its gate answered, the routes, the limits, the terms, and an example request with its answer.](docs/images/provider.png)

We tried it on the vault before this one: [listing 11](https://testnet.bscscan.com/tx/0xf38cb68395a04faa387733a9bc5ccf9c9ba1612dda9e88b8e3c0a42d36713f1f)
is a copy of the demo seller, registered from another wallet and since paused. The app refused to approve
it.

A lookalike address can still confirm a listing of its own, so read the address before you approve.
Confirmed says who runs it, and nothing about whether they are honest.
[docs/threat-model.md](docs/threat-model.md) has the rest of what it does not do.

### Receipts and refunds

An answer from an API can be wrong, and a seller can count wrong. Two things help.

**A receipt.** For ten minutes after an answer, the app that asked can fetch a receipt for it, free. It says which
request it was, what the status and the cost were, what the answer's SHA-256 is and what the session has cost so far,
and the seller signs it with the key it settles with. The app can show it to anyone:

```bash
npm run receipt -- receipt.json answer.json
```

checks the signature against the listing on chain, and the answer against the hash. Change one character of either
and it says no.

The running total is there to show a wrong count. The vault should never take more than the total on the last receipt
and the calls after it. If it does, the buyer has the seller's own signature against it.

**A refund.** The seller pastes the receipt into the web app. It checks it, and fills in the session and the cost. The
seller sends the money back from their revenue, encrypted, straight to the buyer's balance.

A receipt proves what this seller answered and charged. It does not prove that the answer is right. There is no judge
either: the seller decides whether to refund, and the most a bad one can take is the limit you set.
[docs/threat-model.md](docs/threat-model.md) has the rest.

## Who can see what

| Value                       | Who the contract lets read it |
| --------------------------- | ----------------------------- |
| A buyer's balance           | the buyer                     |
| A session's set-aside       | the buyer, the API's settler  |
| A session's spending so far | the buyer, the API's settler  |
| A session's daily limit     | the buyer, the API's settler  |
| What it may reach today     | the buyer, the API's settler  |
| A seller's revenue          | that seller                   |

Nobody else is ever granted anything: not NullFetch, not the deployer, not an administrator, not
another buyer, not another seller. There is no administrator to grant to.

Public, whatever else is true: every address that interacts, which buyer opened a session on which
listing and when, each listing's name, URL and per-call price, the fact and timing of every deposit,
settlement, refund and withdrawal, and the number of sessions in each settlement batch. No event carries an
amount.

The table bounds who the contract lets in, not where a number ends up. Anyone holding a decryption
right can pass it on. See [docs/confidentiality.md](docs/confidentiality.md) for how that is
enforced, and for why a handle derived the same way in two places is the same handle with the same
access list.

## Network privacy

Encryption hides the amounts. It does nothing about who is asking. Without something in front of it
the seller's gate sees the caller's address on every request, and the RPC provider sees which
address reads which wallet. The agent console sends its calls to the seller through the Nym mixnet, so the
destination sees a Nym node instead. The agent tools and the helper send everything that way with `--route nym`, and the
buyer app can send its chain reads that way. All three are off by default, because it is slower.

Routed mode fails closed. If the tunnel is not up the request is not sent, with no fallback to a
direct connection under any timeout.

[docs/routing-report.json](docs/routing-report.json) is the Routing Report of a real run on 2026-12-28. The agent
tools were used directly and then through the mixnet, with paid calls on BSC Testnet:

|                                   | directly | through Nym |
| --------------------------------- | -------- | ----------- |
| Read the chain (BSC Testnet)      | 98 ms    | 871 ms      |
| Get the list of confirmed sellers | 14 ms    | 1,034 ms    |
| Read the seller's prices          | 155 ms   | 613 ms      |
| Pay for an API call               | 205 ms   | 739 ms      |
| Fetch the seller's signed receipt | 146 ms   | 664 ms      |

The seller saw an address in the range of a Nym node and not the machine's own. Nothing went out directly, and a direct request made on
purpose was refused before it left. The only direct connections were the 5 with which Nym's client built the tunnel.
[docs/network-privacy.md](docs/network-privacy.md) lists every flow and why some are not routed, and says what a report of
this kind cannot tell you.

What it does not do is hide anything on chain. A session's buyer and the listing it pays are public
whatever route the calls take.

Paid calls have gone the whole way. On 2026-12-24 the live agent console, in an ordinary desktop
browser, sent one through the mixnet to the hosted seller. It was answered in 686 ms and
[settled on chain](https://testnet.bscscan.com/tx/0x14c811834e88cc57e7d30df199d39a592087579b41e5609a942be18a77c1c447)
four minutes later, for the price of one call. On 2026-12-27 a second run did the same on the current
contract, from the deposit to the withdrawal, and [its usage settled](https://testnet.bscscan.com/tx/0xd064c728f26076d124e1f16677e03cb314602ccb4546023663d117b6206b2e44)
a minute after the app was revoked.

## For sellers

If you already run an API, the gate goes in front of it as a separate process. The API can be written
in anything, and its code does not change. Give the gate an address of its own, such as
`https://nf.example.com`, and the customers you have keep using the old address with the keys they
have.

The packages are not on npm yet, so the gate runs from a clone of this repository. Register a
listing on the seller screen with the gate's address as its endpoint, put the settings that screen
gives you in a file called `.env`, and start it:

```bash
npm run gate
```

Once it answers at that address, the listing appears on the Providers page by itself. Nobody approves
it. The seller screen then gives you a link to put on your own site, so that buyers start from the right
listing.

Tell buyers what your API does with a small file that says so and shows [example calls](docs/deploying.md#say-what-your-api-does).
It fills your page under Providers, and an agent can send an example as it is. Buyers also see whether your gate
was answering in the last few minutes, and how fast.

What it does with a request it has verified:

- **Forwards it** to the same path and query on `NF_UPSTREAM_URL`, with the same method and body. The
  answer is passed back as it arrives, so streamed answers stream.
- **Serves only what `NF_ROUTES` lists**, such as `GET /v1/*, POST /v1/search x5`. There is no default,
  because anything a buyer can reach through the gate is reached with your key. `x5` makes a route
  cost five times the listing's price. Buyers can read the list and the prices, free, at `/nf/info`.
- **Adds your API's own key**, if it needs one, from `NF_UPSTREAM_HEADERS`. Buyers never see it.
- **Charges only for answers.** A 4xx and a 5xx are not charged, and an answer your API breaks off
  partway is given back if it has not been settled yet. A setting brings back the charge for a 4xx.
- **Signs receipts**, with the settler's key, for [any answer in the last ten minutes](#receipts-and-refunds).
- **Keeps the buyer on the gate.** Links in an answer that point at your API's own address, such as the
  next page of a list, are changed to the gate's.

**If your API stores anything for its callers, read this first.** Every buyer reaches it with the same
key, so it sees one customer, and one buyer could read what another left there. `NF_IDENTIFY_BUYER=true`
sends the buyer's address and session number with each request, so your API can keep them apart.

What it does not do. The price of a call is fixed before it is made, so it suits data and search better
than anything billed by tokens or by size. Request bodies stop at 1 MiB unless you raise it. WebSockets
and gRPC are not carried, and a web page cannot call the gate directly.

[docs/deploying.md](docs/deploying.md) has every setting, a Dockerfile, and the things that catch
people: the origin the gate compares byte for byte, the loopback default that a container has to
change, and the state file that holds metered usage and wants a volume.

To put the gate inside a Node server instead, mount it as a request handler on `http.createServer` or
on Express:

```ts
import { createGate, createRequestHandler } from "@nullfetch/gate";

const gate = await createGate({
  chainId: 97,
  vault: "0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F",
  apiId: 1n,
  publicOrigin: "https://nf.example.com",
  upstreamUrl: "http://127.0.0.1:3000",
  routes: ["GET /v1/*"],
  sessions,
  statePath: "./gate-state.json",
});

app.use(createRequestHandler(gate));
```

`sessions` is a source of session records, normally `createChainSessionSource`, which reads the
vault's events and decrypts the figures the settler is allowed to read. Settlement runs as its own
loop, `createSettlementLoop`, which batches and submits. `packages/gate/src/runner.ts` is all of that
wired together, and `apps/demo-rpc` is a seller that adds a rule of its own on top of it.

Two things a seller does not have to do: store anything per customer beyond the gate's own state
file, or change any code to accept routed traffic. One thing a seller must not do: rate limit or block
by network address, because many unrelated callers share a few Nym exit addresses.

## For buyers and agents

There are three ways to spend a budget you approved. None is on npm yet, so for now each runs from a clone
of this repository.

### With an agent

`apps/mcp` is an MCP server that runs on your machine, for any agent that can use one. You paste no key
into it and give it no wallet:

1. Tell the agent to connect to NullFetch. It makes a key of its own, and gives you a link and a code.
2. Open the link. Check that the page shows the same code, choose the provider, a limit and an end date,
   and approve with your wallet.
3. Tell the agent it is done. It finds the session on chain by itself.

It has four tools: `list_apis`, `connect`, `status` and `call`. `list_apis` says what each API does and gives the
seller's example calls. `status` keeps a running total of what the
calls cost, which you can compare with what the web app says was taken. `call` can keep a
[receipt](#receipts-and-refunds) beside the answer, and says so if the seller has signed for more than was
counted on your machine. You can also set the most one call
and one day may cost, so an agent stuck in a loop stops long before the budget does.
[apps/mcp/README.md](apps/mcp/README.md) has the setup, which is one entry in the agent's list of MCP servers,
and what to know before you approve anything. If your agent controls your browser, keep your wallet on a device
it cannot reach, or it could approve a budget for itself. For an agent that reads skills there is
[skills/nullfetch/SKILL.md](skills/nullfetch/SKILL.md), and the web app serves
[llms.txt](https://nullfetch-demo.vercel.app/llms.txt).

An agent that finds a gate on its own is told where to go: a call with no session is answered with where
the prices are and where its owner can approve it. If the seller also takes [x402](#if-you-know-x402), the
answer says so in x402's own way. Calls go out directly, so the seller sees the address
of the machine. With `--route nym` in the agent's settings, all of it goes through the [Nym mixnet](#network-privacy).

### With a program you already have

Approve an app in the web app and copy the session string, which is shown once. Then start the helper:

```bash
npm run helper
```

It asks for the session string, finds the seller on chain, and gives you an address on your own machine,
`http://127.0.0.1:8402`. Use that in place of the seller's address and nothing else changes: it signs each
request on the way out. curl, Python, axios and the OpenAI SDK all work this way.

```bash
curl http://127.0.0.1:8402/nf/info
```

shows what is on sale and what each call costs. A chat library takes the address as its base URL:

```python
client = OpenAI(base_url="http://127.0.0.1:8402/v1", api_key="not used")
```

Some things to know about it:

- **Any program on the same machine can spend from the session** while it runs. It answers only on the
  machine it runs on, and lets a web browser read the prices and nothing else.
- **Your own keys stay with you.** A program often sends the key it has for the service it was written
  for. The helper drops any header that sounds like one, such as `Authorization`, `Cookie` or `x-api-key`,
  rather than hand it to this seller, and tells you which. A key written into the address itself is not
  caught.
- **It never signs a call twice.** The program using it might, if it retries by itself.
- **You can limit it.** `npm run helper -- --max-call 0.01 --max-day 1` sends no call that costs more than
  0.01 cUSDC, and stops at 1 cUSDC a day, counted from when it starts.
- **It adds up what you are charged.** It prints each call with what the seller's answer said it cost, and the
  total since it started. The web app shows what was really taken. A call with no clear answer is marked and
  left out of the total, since it may or may not have been charged. An answer that breaks off halfway stays
  in the total, though the seller normally gives that charge back.
- **It connects directly**, so the seller sees your network address. `npm run helper -- --route nym` sends everything
  through the Nym mixnet instead, slower.

### From your own code

This uses a session string as well. The string reaches a process through an environment variable or standard input, never a command-line
argument, because arguments are visible to every process on the machine.

```ts
import { createNullFetchClient } from "@nullfetch/client";

const session = process.env.NULLFETCH_SESSION;
if (session === undefined) throw new Error("NULLFETCH_SESSION is not set.");

const client = createNullFetchClient({
  session,
  origin: "https://api.example.com",
  chainId: 97,
  vault: "0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F",
});

const response = await client.fetch("/rpc", {
  method: "POST",
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
});
```

Each request is signed over its origin, chain id, vault, session, method, canonical path and body,
and carries a timestamp and a nonce. A signature is good for one request, at one hostname, for up
to a minute. The client signs for the one seller it was given and refuses every other address.

To keep a [receipt](#receipts-and-refunds), read the body and ask for one:

```ts
const body = new Uint8Array(await response.arrayBuffer());
const receipt = await client.receipt(response, body);
```

It checks that the receipt is for this request and this answer before it hands it over. The helper has no receipts.

To route through the mixnet, pass a routed fetch:

```ts
import { createNymFetch, createTunnel } from "@nullfetch/nym";

const tunnel = createTunnel();
const client = createNullFetchClient({
  session,
  origin: "https://api.example.com",
  chainId: 97,
  vault: "0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F",
  fetch: createNymFetch(tunnel),
  routed: true,
});
```

The client never repeats a call that may have been served, and hands a redirect back rather than following it.
Aborting does not cancel a request already inside the tunnel, so the gate may have served and metered it
either way. Whether to repeat it belongs to whoever is paying. If the seller refuses a call because this
machine's clock is wrong, nothing was served, so the client signs it again by the seller's clock and sends it once
more.

### If you know x402

A seller can take ordinary x402 payments beside sessions, with one setting. An agent that already has an
x402 wallet then pays for a call without an account here and without any code of ours. The same API has two
doors:

|                                  | A session                                       | x402                                      |
| -------------------------------- | ----------------------------------------------- | ----------------------------------------- |
| Who can see what is paid         | The buyer and the seller                        | Everyone                                  |
| Transactions                     | One for a batch of sessions, however many calls | One for each call                         |
| What the buyer does first        | Deposits, and approves the app once             | Lets x402's contract move the token, once |
| What stops an agent overspending | A limit on chain, and revoking                  | Whatever the agent's own wallet allows    |

It is off until the seller turns it on, and `/nf/info` says which it is. The demo seller takes both, and charges
0.01 for a call paid with x402: [this one](https://testnet.bscscan.com/tx/0xc9bc3c2f4e19b33d80ea5c2215fcf8185b803e1c572c7e788e80393b879c1397) was, and the amount is there for anyone to read.
A few limits:

- It takes x402 version 2, the `exact` scheme through Permit2, in the test USDC that cUSDC wraps.
- An x402 client pays only in tokens it knows, and it knows none on BSC. Tell it about this one:

```ts
const x402 = new x402Client().register("eip155:97", new ExactEvmScheme(account)).setSpendControls({
  allowedAssets: [{ network: "eip155:97", asset: "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC" }],
});
const fetchPaid = wrapFetchWithPayment(fetch, x402);
```

An agent that pays in many places can keep its spending at one of them private. Put a session underneath:

```ts
import { sessionFetch } from "@nullfetch/client";

const fetchPaid = wrapFetchWithPayment(sessionFetch(client), x402);
```

Calls to that seller are paid from the session, and the rest with x402. When the session runs out the call
fails. It does not go on in public.

A session is the same prepaid shape as x402's own
[batch settlement](https://github.com/x402-foundation/x402/blob/main/specs/schemes/batch-settlement/scheme_batch_settlement_evm.md):
deposit once, sign each request off chain, settle in batches. There the balances and claims are plain
numbers on chain. Here the balances, budgets and revenue are encrypted.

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
unwrapping the token are public amounts. Revoking takes effect in a few seconds, or in about a
minute if the seller's gate has lost sight of the chain, and not instantly.

Zama's access control list and the token's own blocklists sit outside this code and can both stop a
transfer. That is in the threat model, not in a claim that withdrawals cannot be blocked at all.

This runs on testnet. [docs/mainnet.md](docs/mainnet.md) is what stands between here and BSC mainnet:
what carries over unchanged, what does not, what an audit should attack first, and why there is
nothing on BSC mainnet for the vault to hold yet.

## What it costs

A paid request touches no chain at all: the gate verifies a signature and meters locally. The chain
is involved three times in a usage cycle, when a buyer deposits, when they approve an app, and when the seller
settles, and settlement is one transaction for a whole batch of sessions rather than one per call.

Measured on BSC testnet against the deployed vault: a deposit is about 1.03 million gas, approving
an app about 943,000, settling one session about 541,000, or 659,000 the first time on a new day, and a refund
about 458,000. Twelve sessions settled together cost about 261,000 each. A whole run from registering a listing to
both parties withdrawing is 4.06 million. A call paid for with x402 is a transaction of its own, about 87,000 gas,
so a settlement costs about what six of those do.

At the prices on BSC mainnet on 26 December 2026, approving an app would be about two cents and settling one session
about one. [docs/mainnet.md](docs/mainnet.md#what-it-would-cost) has the rest, and how often a seller should settle
there. [docs/gas-and-fhe-costs.md](docs/gas-and-fhe-costs.md) has every figure, the HCU budget that sets
the batch size at 12, and why the second run is cheaper than the first.

## Run it yourself

Node 22.18 or later, and Foundry.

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

1,151 TypeScript tests and 179 contract tests. Both run with no network: the seven fork tests that want
a testnet RPC skip themselves unless `BNB_SMART_CHAIN_TESTNET_RPC_URL` is set. Two scanners run in CI
alongside them, one failing the build on any plaintext amount in a public parameter, return value,
event field or struct member except the price, and one walking the Solidity syntax tree for
branching on a revealed value.

To run the whole thing locally, put the settings from `.env.example` in a file called `.env`, then
start the demo seller with `npm run dev:demo-rpc` and the agent with
`npm run agent`. To deploy, set the environment variables listed in `.env.example` and run
`npm run deploy:testnet`, then `npm run verify:testnet`.

## Prior work

NullFetch v1 (github.com/ronniethedevv/nullfetch) was built for the Zama Developer Program,
Season 3, on Sepolia. It verified encrypted API keys with on-chain attestations. This version is a
new codebase written during the hackathon: the vault contract with encrypted balances and
set-asides, signed sessions, encrypted batch settlement, the gate and client packages, Nym routing
with the Routing Report, and the web app.

## License

MIT. The two fonts in `apps/web/src/fonts`, Manrope and JetBrains Mono, are under the SIL Open Font
License, and each licence is beside its font.
