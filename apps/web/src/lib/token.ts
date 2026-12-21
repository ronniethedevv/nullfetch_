/**
 * cUSDC's decimals.
 *
 * `decimals()` on both the cUSDC wrapper and its underlying on chain 97 returns 6, so every amount in
 * this app is base units at 6 decimals. It is a constant rather than a read because it is used in
 * input parsing, where an undefined value during loading would silently change what a typed
 * number means.
 */
export const TOKEN_DECIMALS = 6;

/** What the demo mints when a buyer asks for test USDC: 100 USDC. */
export const FAUCET_AMOUNT = 100_000_000n;
