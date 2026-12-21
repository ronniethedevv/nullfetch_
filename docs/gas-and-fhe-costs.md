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

Taken with `resetHCU()` and `lastHCU()` in `contracts/test/NullFetchVaultSession.t.sol`, against the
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

## Batch size

One settled session costs about 1,303,000 HCU and 210,000 of depth:

| Step                             | Operation | HCU     |
| -------------------------------- | --------- | ------- |
| `saturatingSub(total, spent)`    | min + sub | 381,000 |
| `saturatingSub(setAside, spent)` | min + sub | 381,000 |
| `min` of the two                 | min       | 219,000 |
| `spent += charge`                | add       | 162,000 |
| `revenue += charge`              | add       | 162,000 |

**The per-transaction cap binds, not the depth cap.** At 1,303,000 HCU per session the 20,000,000
cap allows 15 sessions, while the 5,000,000 depth cap would allow about 24. Folding the batch's
charges as a binary tree would shorten the revenue chain and so reduce depth, which is not the
constraint, so it would not buy a larger batch.

`MAX_BATCH` is 12, not 15. A batch of 15 would run at about 19,500,000, inside the cap but with 2%
to spare, and a batch that reverts on HCU costs the settler a round trip through a rate-limited
relayer inside a two hour grace window, while one extra batch costs only gas. 12 leaves a fifth of
the budget spare. The gate reads `MAX_BATCH()` from the contract rather than carrying its own copy.

A cheaper settlement is possible by storing the remaining headroom instead of recomputing
`setAside - spent` each time, which would save one min and one sub per session. It changes the
storage layout and what the gate and UI read, so it is not worth doing for roughly 15%.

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
