# Confidentiality

Which numbers in NullFetch are encrypted, who can read each one, how that is enforced, and what
stays public. `docs/threat-model.md` covers what an attacker gets and what the design does not
protect. This document is the detail underneath it.

Everything here is about `contracts/src/NullFetchVault.sol`, the contract deployed at
`0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F` on BSC testnet, whose source Sourcify reports as an
exact match for that address.

## The six encrypted values

| Value                       | Who the contract lets read it | Why that party needs it                                                                                                                                                  |
| --------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A buyer's balance           | the buyer                     | Nobody else has any reason to know it, and no part of the system needs to.                                                                                               |
| A session's set-aside       | the buyer, the API's settler  | The settler has to know when an app has reached its limit. It learns the smaller of the cap the buyer chose and that buyer's balance at the time, for that session only. |
| A session's spending so far | the buyer, the API's settler  | The settler metered it, so it knew the figure before the chain did.                                                                                                      |
| A session's daily limit     | the buyer, the API's settler  | The settler has to stop serving an app that has reached it. Without a limit this is as large as the set-aside, and only these two can tell.                              |
| What it may reach today     | the buyer, the API's settler  | The spending so far plus the daily limit, held to the set-aside. It follows from the three above.                                                                        |
| A seller's revenue          | that seller                   | One total per seller, not one per listing, so it does not say which API earned what.                                                                                     |

Two more encrypted values exist in passing: an amount moving between the vault and the token, and
the boolean the deposit hook hands back to it. Both are granted to the token contract for the length
of a single call, and to no other address.

Nobody else is ever granted anything. Not NullFetch, not the deployer, not an administrator, not
another buyer, not another seller. There is no administrator to grant to: the contract has no owner,
no roles, no pause and no upgrade path, and its constructor stores one immutable address, the token.

## Two things the table does not say

**It bounds who the contract lets in, not where a number ends up.** Anyone granted a handle can pass
that right on with `delegateForUserDecryption`, or simply say the number out loud. No contract can
prevent that.

**The rows name roles, not addresses, and one role is filled by the API's owner.** The owner chooses
the settler address when they register a listing, and `updateApi` lets them point it at a different
one afterwards. `refreshAcl` then grants the new address the four numbers of one session at a time. The address it replaced keeps what it already had, because a grant cannot be taken back. So
the set of addresses holding the settler role on a given API can grow, and only the owner can grow
it. Revoking the app is what ends the access that matters, since it stops any further spending.

## What is public

Everything that is not in the table above. In particular, all nine events, none of which carries an
amount:

| Event                                                                         | What it says                                            |
| ----------------------------------------------------------------------------- | ------------------------------------------------------- |
| `ApiRegistered(apiId, owner, settler, pricePerCall, name, endpoint)`          | A listing exists, and who owns it                       |
| `ApiUpdated(apiId, settler, pricePerCall, active)`                            | Its settler, price or active flag changed               |
| `SessionOpened(sessionId, buyer, apiId, sessionKey, pricePerCall, expiresAt)` | An app was approved, and when it expires                |
| `Deposited(buyer)`                                                            | That address deposited. Not how much                    |
| `Settled(apiId, batchId, sessionIds)`                                         | Which sessions had usage in this batch. Not how much    |
| `SessionRevoked(sessionId)`, `SessionClosed(sessionId)`                       | The session ended                                       |
| `Refunded(sessionId, buyer)`                                                  | The seller gave that buyer something back. Not how much |
| `Withdrawn(account)`                                                          | That address withdrew. Not how much                     |

The only money value anywhere in the public surface is `pricePerCall`, which has to be public so a
buyer can work out what a call costs before paying for one. A scanner in CI reads the compiled ABI
and fails the build on any other integer in a public parameter, return value, event field or struct
member unless its exact name is in an allowlist with a reason recorded.

A session also shows the UTC day it was last settled on, which the `Settled` events say as well. It does not show
whether it has a daily limit. A buyer who wants none encrypts the cap a second time, and nobody watching can tell
the two apart.

Calldata is public too, and worth saying separately because people forget it. `Settled` names which
sessions were charged, and those ids are in the transaction's calldata whether or not the event
repeats them. Session ids are public, buyer addresses are public, and which API a session pays is
public. Routing calls through a mixnet changes none of that: it changes who sees your network
address, not what the ledger says.

## How access is enforced

Zama's FHEVM keeps an access list per encrypted handle. A user can decrypt a value only when both
that user and the contract holding it are on the list.

The vault grants an account a right in exactly eleven places, and every one matches a row of the
table: a balance to the account that owns it, a session's four numbers to its
buyer and to the API's settler, and revenue to the API owner. Separately it grants itself the right
to keep computing on what it stores, which is what `allowThis` is for and which lets nobody read
anything, and it makes three transient grants to the token so that the token can run the arithmetic
of a transfer. Those twenty-one calls are the entire access surface of the contract.

The contract never calls `makePubliclyDecryptable`, so the vault itself makes nothing public.
Anyone the table grants can still pass the right on, or ask the token to disclose a handle they are
allowed on: the deployed token exposes `requestDiscloseEncryptedAmount`. The vault closing its own
path is not the same as the value being unreachable.

Every time a stored handle is replaced, the grants are re-applied, because a new handle starts with
an empty list. A handle that is written and not re-granted is unreadable by anyone, including its
owner, which is a bug this contract's tests look for rather than a safety property to rely on.

## Handles are deterministic, and that is a leak if you ignore it

This is the part of FHEVM that is easy to get wrong, and getting it wrong here produced a real leak
twice during development. It is written up because anyone building on FHEVM will meet it.

A handle is derived from the operation and its operands. The same operation on the same operands
produces the same handle in every contract on the chain. Two contracts that compute the same value
the same way therefore share one handle, and a handle has one access list. A contract cannot keep
another contract off a handle it derived identically.

The consequence: an accumulator must never start from a trivially encrypted constant. A session's
spending and a seller's revenue both start at zero and both rise by the same charge. When both were
first written as `add(asEuint64(0), charge)` they were one handle with one access list, so the API
owner gained the buyer's spending and the settler gained the owner's revenue. Worse, any other
session whose spending reached the same figure by the same derivation was that same handle again, and
session ids are public, so a party on the list could tell which sessions those were and read a figure
it had no right to.

The same shape bit the first deposit: `add(asEuint64(0), amount)` reproduces exactly the handle the
token derives for its own balance of the vault, which would have inherited the token's own grant.

Every accumulator in this contract now starts from a handle of its own. A session's spending starts
as `min(setAside, asEuint64(0))`, which is still zero but is rooted in that session's own set-aside,
a value no other session and no other contract can reproduce. The scalar form the revenue chain uses
would not do here, because a batch settling one session against an unset revenue row would derive the
same handle again and bring the leak back.

Four tests in `contracts/test/NullFetchVaultHandles.t.sol` hold the line: no two stored handles are
ever equal, but for a daily limit and what the session may reach on its first day, which are one number with the
same two readers, every stored handle has exactly the access list the table grants and no more, an
unsettled session's spending is not shared with strangers, and two buyers who have never been funded
do not share a handle. They use real decryption calls per actor with negative cases, never
`plaintextOf`, which bypasses the access list and so would prove nothing about permission.

## The arithmetic

Encrypted values cannot steer control flow. `if`, `require` and `revert` cannot see them, so a
condition on an encrypted value is computed both ways and chosen with `select`, and a limit is
applied with `min`. A second scanner in CI walks the compiled syntax tree and fails the build on a
branch over an encrypted value, on unwrapping a handle to compare it, and on any call that reveals
one.

Subtraction needs care of its own. A plain subtraction on two encrypted values wraps rather than
reverting, so a result that should be negative becomes a number near two to the sixty-fourth. Every
subtraction in this contract uses `FHESafeMath.saturatingSub`, which floors at zero. There is not one
bare subtraction of an encrypted pair in the file, including in the places where the operands are
provably ordered and it would have been safe.

## Reading your own numbers

Decryption happens off chain. The app asks Zama's relayer, and the relayer answers only for a signed
permit from an account the access list names.

The permit is asked for on a click and never on page load, so opening the app prompts no wallet. It
names the vault and nothing else: a permit naming no contract at all is valid for every contract,
which is not what someone pressing one button has agreed to. It lasts one day, which is why the
button says it unlocks your numbers for 24 hours.

A decrypted value is cached per account and chain, so switching account does not show the previous
account's numbers, and a value that has never been decrypted shows as hidden rather than as zero. A
handle the contract has never written is thirty-two zero bytes and decrypts to nothing, which is not
the same as a balance of zero, and the app distinguishes the two.

## Limits

The confidentiality guarantees above are about values the contract holds. They say nothing about what
can be inferred from timing, from the public price, or from the amounts converted into and out of the
confidential token, and they do not cover network identity. Those are in `docs/threat-model.md`,
along with the trust assumptions and the gaps that are known and not closed.
