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
| `openSession`                                | 819,032    | 600,000   | 12% of depth               |
| `settle`, batch of 12                        | 15,631,000 | 2,515,000 | 78% of the transaction cap |
| `withdraw`                                   | 967,032    | 588,000   | 12% of depth               |

The deposit figure covers the token's own transfer as well as the vault's credit, because one
`confidentialTransferAndCall` does both.

`openSession` rose from 600,032 by one `min`, 219,000 HCU. A session's `spent` counter starts at
`FHE.min(setAside, FHE.asEuint64(0))` rather than `FHE.asEuint64(0)`, because a trivially encrypted
zero is one handle shared by every contract on the chain, and anyone already on that handle's
allow list can read an unsettled session's spending as zero. The `min` derives a zero of this
session's own. It adds nothing to the depth, because it sits beside the set-aside rather than on
the longest chain.

## Gas on BSC testnet

HCU is the cost FHEVM adds. Gas is still gas, and these are the real figures, read from the receipts
of two complete runs against the deployed vault on chain 97. Every number below was re-read from the
chain rather than copied from a log.

| Operation           | First run | Second run | Paid by     |
| ------------------- | --------- | ---------- | ----------- |
| `registerApi`       | 143,058   | 125,958    | the seller  |
| `wrap` the token    | 354,360   | 354,360    | the buyer   |
| `deposit`           | 1,072,715 | 1,034,193  | the buyer   |
| `openSession`       | 776,872   | 759,784    | the buyer   |
| `settle`, 1 session | 590,784   | 577,699    | the settler |
| `withdraw`          | 491,857   | 491,857    | the buyer   |
| `withdrawRevenue`   | 491,835   | 491,835    | the seller  |
| `revokeSession`     | 33,658    | not run    | the buyer   |

Deploying the vault cost 4,524,366 gas for 20,335 bytes of runtime bytecode. A whole run, from
registering a listing to both parties withdrawing, cost 4,003,860 gas the first time and 3,918,065
the second. Those totals also carry two steps the table leaves out, minting the test USDC and
approving the wrapper, because a run has to fund itself before it can do anything.

**The second run is cheaper because the first one paid for the cold storage.** The difference is
85,795 gas, spread across the operations that touch a slot the other run had already written.
`withdraw` is identical in both runs because it writes the same slots either way. Estimate from the
second column, not the first: a real deployment's second user is the normal case.

One detail worth having, because it explains why the first column is lower than an earlier
measurement of the same code. These runs are against a freshly deployed vault, but the confidential
token it calls is the same contract as before, and its slots were already warm. So `wrap` and
`withdrawRevenue` cost the same in both columns here, where against a cold token they differed. A
genuinely first-ever run, cold vault and cold token both, is more expensive than either column.

**On what a call costs.** These transactions were mined at 0.1 gwei, which is BSC testnet being
quiet, and put the whole loop at about 0.0004 tBNB. Mainnet is not a reliable guide from this: at 1
gwei the same loop is about 0.0040 BNB and at 3 gwei about 0.0120 BNB. What the figures do settle is
the shape of the cost. The three confidential operations, `deposit`, `openSession` and `settle`, are
each roughly 0.5 to 1.1 million gas, which is ten to twenty times an ordinary ERC-20 transfer, and
`revokeSession` is 33,658 because it writes one timestamp and touches nothing encrypted.

**Settlement is per batch, not per call.** The figures above settle one session, because each run
had one. A seller metering a thousand calls across twelve sessions pays one `settle` for all of
them, so the per-call share of settlement falls with usage. A call paid for with x402 has no such share: each
is [a transaction of its own](https://testnet.bscscan.com/tx/0xe4efb8d57f4b5fc99761a6f8838e19c32cc302d010ccc1b5d56a2a4a5490e731),
86,504 gas, paid by the seller. Nothing in a paid request touches the
chain at all: the gate verifies a signature and meters locally.

## Batch size

One settled session costs about 1,303,000 HCU and 210,000 of depth:

| Step                             | Operation | HCU     |
| -------------------------------- | --------- | ------- |
| `saturatingSub(total, spent)`    | min + sub | 381,000 |
| `saturatingSub(setAside, spent)` | min + sub | 381,000 |
| `min` of the two                 | min       | 219,000 |
| `spent += charge`                | add       | 162,000 |
| `revenue += charge`              | add       | 162,000 |

The rows sum to 1,305,000 against a measured 1,302,583, because each is the price of the operation
rather than a figure read back from that run. The measured number is the one to trust.

**The per-transaction cap binds, not the depth cap.** At 1,303,000 HCU per session the 20,000,000
cap allows 15 sessions, while the 5,000,000 depth cap would allow about 24. Folding the batch's
charges as a binary tree would shorten the revenue chain and so reduce depth, which is not the
constraint, so it would not buy a larger batch.

`MAX_BATCH` is 12, not 15. A batch of 15 would run at about 19,500,000, inside the cap but with 2%
to spare, and a batch that reverts on HCU costs the settler a round trip through a rate-limited
relayer inside a two hour grace window, while one extra batch costs only gas. 12 leaves a fifth of
the budget spare. The gate reads `MAX_BATCH()` from the contract rather than carrying its own copy.

A cheaper settlement is possible by storing the remaining headroom instead of recomputing
`setAside - spent` each time. That removes the second row of the table above, 381,000 of 1,303,000,
which is 29% per session, and on its own would take the batch from 15 sessions to about 21. The
reason not to do it is the change itself rather than the size of the saving: it alters the storage
layout and what the gate and the UI read, and `MAX_BATCH` is already comfortable at 12. An earlier
version of this paragraph said 15%, which was wrong.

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
