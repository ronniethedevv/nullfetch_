# Gas and FHE costs

Every confidential operation on FHEVM costs homomorphic complexity units (HCU) as well as gas. The
protocol caps three things: the HCU of one transaction, the HCU of the longest chain of dependent
operations inside that transaction (the depth), and the HCU of a block.

Limits read from the deployed `HCULimit` on BSC testnet (chain 97):

| Limit                 | Value               | Read with                   |
| --------------------- | ------------------- | --------------------------- |
| Per transaction       | 20,000,000          | `getMaxHCUPerTx()`          |
| Depth per transaction | 5,000,000           | `getMaxHCUDepthPerTx()`     |
| Per block             | 281,474,976,710,655 | `getGlobalHCUCapPerBlock()` |

## Measurements

Taken with `resetHCU()` and `lastHCU()` in the `*CostTest` and `BatchSizeTest` suites under `contracts/test/`, against the
cleartext stack that `@fhevm/forge` deploys. Figures are for one transaction each.

| Operation                                    | HCU        | Depth     | Share of the binding cap   |
| -------------------------------------------- | ---------- | --------- | -------------------------- |
| `deposit` through the ERC-7984 receiver hook | 1,551,128  | 738,000   | 15% of depth               |
| `openSession`                                | 1,038,032  | 600,000   | 12% of depth               |
| `settle`, 12 sessions, later that day        | 11,059,000 | 2,515,000 | 55% of the transaction cap |
| `settle`, 12 sessions, first time that day   | 15,631,000 | 2,896,000 | 78% of the transaction cap |
| `refund`                                     | 762,000    | 600,000   | 12% of depth               |
| `withdraw`                                   | 967,032    | 588,000   | 12% of depth               |

The deposit figure covers the token's own transfer as well as the vault's credit, because one
`confidentialTransferAndCall` does both.

Two of the operations in `openSession` are there for reasons that do not show, a `min` of 219,000 HCU each. One
holds the daily limit to the set-aside, so that adding it to the spending later cannot wrap. The other is about
who can read what. A session's `spent` counter starts at `FHE.min(setAside, FHE.asEuint64(0))` rather than `FHE.asEuint64(0)`, because a trivially encrypted
zero is one handle shared by every contract on the chain, and anyone already on that handle's
allow list can read an unsettled session's spending as zero. The `min` derives a zero of this
session's own. Neither adds to the depth, because they sit beside the longest chain and not on it.

## Gas on BSC testnet

HCU is the cost FHEVM adds. Gas is still gas, and these are the real figures, read from the receipts
of two complete runs against the deployed vault on chain 97. Every number below was re-read from the
chain rather than copied from a log.

| Operation           | First run | Second run | Paid by     |
| ------------------- | --------- | ---------- | ----------- |
| `registerApi`       | 125,958   | 125,922    | the seller  |
| `wrap` the token    | 354,360   | 354,360    | the buyer   |
| `deposit`           | 1,072,697 | 1,034,227  | the buyer   |
| `openSession`       | 960,006   | 942,894    | the buyer   |
| `settle`, 1 session | 554,573   | 541,456    | the settler |
| `withdraw`          | 491,791   | 491,791    | the buyer   |
| `withdrawRevenue`   | 491,857   | 491,857    | the seller  |
| `refund`            | 458,343   | not run    | the seller  |
| `revokeSession`     | 33,658    | not run    | the buyer   |

Deploying the vault cost 4,875,497 gas for 21,965 bytes of runtime bytecode. A whole run, from
registering a listing to both parties withdrawing, cost 4,133,621 gas the first time and 4,064,886
the second. Those totals leave out the refund and the revoke, and carry two steps the table does not show, minting
the test USDC and approving the wrapper, because a run has to fund itself before it can do anything.

**The second run is cheaper because the first one paid for the cold storage.** The difference is
68,735 gas, nearly all of it in the operations that touch a slot the other run had already written.
Estimate from the second column, not the first: a real deployment's second user is the normal case. The very first
listing on the vault, which neither run registered, cost 187,973.

Both runs settled on the day the session was opened. The first settlement on a later day does two more encrypted
operations. For one session on the hosted seller,
[that settlement](https://testnet.bscscan.com/tx/0xa35ffbf3ff7750ef49f87bc517fd944d7dbecd2634996c420cebd0905e8ab80d)
cost 659,149 gas, against 541,444 for
[the one](https://testnet.bscscan.com/tx/0xd490d2b1539418d609c8650171c6402aad636cbcaf7ce60ca5b4afe2fb9baa6e) the day before.

The confidential token these runs call had been used before, so its own slots were already warm. A
genuinely first-ever run, cold vault and cold token both, is more expensive than either column.

**On what a call costs.** These transactions were mined at 0.1 gwei, which is BSC testnet being
quiet, and put the whole loop at about 0.0004 tBNB. What the same gas would cost on mainnet is in
[mainnet.md](mainnet.md#what-it-would-cost). What the figures do settle is the shape of the cost. The three confidential operations, `deposit`, `openSession` and `settle`, are
each roughly 0.5 to 1.1 million gas, which is ten to twenty times an ordinary ERC-20 transfer, and
`revokeSession` is 33,658 because it writes one timestamp and touches nothing encrypted.

**Settlement is per batch, not per call.** The figures above settle one session, because each run
had one. A seller metering a thousand calls across twelve sessions pays one `settle` for all of
them, so the per-call share of settlement falls with usage. A
[full batch of twelve](https://testnet.bscscan.com/tx/0xb46efd7f3410aa1d9eab9725783fbbe2b1af3e9917bdaca56d88f2d3c7815e1d)
cost 3,131,091 gas, which is 260,924 for each session, or half of what one costs alone. Asked for the same batch with
the clock put forward to the next day, when each session takes two more operations, the vault accepts it for
4,787,328. A call paid for with x402 has no such share: each
is [a transaction of its own](https://testnet.bscscan.com/tx/0xe4efb8d57f4b5fc99761a6f8838e19c32cc302d010ccc1b5d56a2a4a5490e731),
86,504 gas, paid by the seller. Nothing in a paid request touches the
chain at all: the gate verifies a signature and meters locally.

## Batch size

What a session costs depends on whether it has been settled that day already. This is every time:

| Step                       | Operation | HCU     |
| -------------------------- | --------- | ------- |
| `min(total, ceiling)`      | min       | 219,000 |
| `saturatingSub` of `spent` | min + sub | 381,000 |
| `spent += charge`          | add       | 162,000 |
| `revenue += charge`        | add       | 162,000 |

And this once more for the first settlement of each UTC day, to work out what the session may reach that day:

| Step                            | Operation | HCU     |
| ------------------------------- | --------- | ------- |
| `spent + dailyLimit`            | add       | 162,000 |
| `min` of that and the set-aside | min       | 219,000 |

The rows sum to 924,000 and 1,305,000 against a measured 921,583 and 1,302,583, because each is the price of
the operation rather than a figure read back from that run. The measured numbers are the ones to trust.

**The daily limit costs a buyer who does not want one nothing extra to settle.** The vault before this one had no
daily limit and paid 1,302,583 for every session, every time. It subtracted twice, the spending from the total and
from the set-aside, and took the smaller. Holding the total to the ceiling first and subtracting once comes to the
same answer for 381,000 less. A new day spends that saving, and every other settlement keeps it.

**The per-transaction cap binds, not the depth cap.** A batch has to fit when every session in it is new that day,
which is what the first one after midnight looks like. At 1,303,000 HCU per session the 20,000,000 cap allows 15
sessions, while the 5,000,000 depth cap would allow more than 20. Folding the batch's charges as a binary tree would
shorten the revenue chain and so reduce depth, which is not the constraint, so it would not buy a larger batch.

`MAX_BATCH` is 12, not 15. A batch of 15 would run at about 19,500,000, inside the cap but with 2%
to spare, and a batch that reverts on HCU costs the settler a round trip through a rate-limited
relayer inside a two hour grace window, while one extra batch costs only gas. 12 leaves a fifth of
the budget spare. The gate reads `MAX_BATCH()` from the contract rather than carrying its own copy.

## Measuring these honestly

A whole Foundry test runs as **one** transaction, so the HCU meter accumulates across every call the
test makes, and so does the depth that the cap is applied to. Two consequences:

- `resetHCU()` clears the meter's reading, but a chain built earlier in the same test still counts
  toward the depth of a later call. Anything measured after other confidential work in the same test
  body reads high. Put the setup behind a real transaction boundary, which in Foundry means `setUp`.
- Depth does reset at a transaction boundary. A handle's own reading, which `getHCU(value)` returns,
  keeps rising for the life of the value, but the cap applies only to the chain built in the current
  transaction. A balance that has been through hundreds of transfers is not closer to the cap than a
  fresh one. Measured directly: a handle whose reading stood at 3,857,032 was extended in a new
  transaction at a depth of 133,000.

A test that performs in one body what the chain would do in many transactions can therefore hit
`HCUTransactionDepthLimitExceeded` where no real sequence would. Lift the cap for that setup with
`disableHCUDepthLimit()` and keep a separate test that holds the real path to both budgets.
