# Gas and FHE costs

Every confidential operation on FHEVM costs homomorphic complexity units (HCU) as well as gas. The
protocol caps three things: the HCU of one transaction, the HCU of the longest chain of dependent
operations inside that transaction (the depth), and the HCU of a block.

Limits read from the deployed `HCULimit` on BSC testnet (chain 97):

| Limit | Value | Read with |
| --- | --- | --- |
| Per transaction | 20,000,000 | `getMaxHCUPerTx()` |
| Depth per transaction | 5,000,000 | `getMaxHCUDepthPerTx()` |
| Per block | 281,474,976,710,655 | `getGlobalHCUCapPerBlock()` |

## Measurements

Taken with `resetHCU()` and `lastHCU()` in `contracts/test/NullFetchVaultSession.t.sol`, against the
cleartext stack that `@fhevm/forge` deploys. Figures are for one transaction each.

| Operation | HCU | Depth | Headroom on depth |
| --- | --- | --- | --- |
| `deposit` through the ERC-7984 receiver hook | 1,551,128 | 738,000 | 6.8x |
| `openSession` | 600,032 | 600,000 | 8.3x |

The deposit figure covers the token's own transfer as well as the vault's credit, because one
`confidentialTransferAndCall` does both.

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
