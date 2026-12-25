// Sends a fixed list of attacks at the deployed vault and records what the chain did with each one.
// Every attack in the list is expected to be refused. A row that is not refused is a finding, and the
// script says so in its summary rather than exiting quietly.
//
//   node scripts/attack-testnet.mjs            # simulate every attack, send nothing
//   node scripts/attack-testnet.mjs --send     # also mine the ones a held key can sign
//
// Keys come from DEPLOYER_PRIVATE_KEY (the buyer) and SETTLER_PRIVATE_KEY (the seller) and are never
// printed. Attacks attributed to an outsider are simulated from an address nobody holds, so they need
// no key and no funds.
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, encodeFunctionData, decodeErrorResult, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const SEND = process.argv.includes("--send");
const RPC = process.env.BNB_SMART_CHAIN_TESTNET_RPC_URL;
if (!RPC) throw new Error("BNB_SMART_CHAIN_TESTNET_RPC_URL is not set.");

const deployments = JSON.parse(readFileSync("deployments.json", "utf8"))["97"];
const ABI = JSON.parse(readFileSync("contracts/out/NullFetchVault.sol/NullFetchVault.json", "utf8")).abi;
const VAULT = deployments.vault;
const EXPLORER = deployments.explorer;

const buyer = privateKeyToAccount(process.env.DEPLOYER_PRIVATE_KEY);
const seller = privateKeyToAccount(process.env.SETTLER_PRIVATE_KEY);
// Nobody holds this address. It stands in for any account that has no part in the system.
const OUTSIDER = "0x000000000000000000000000000000000000dEaD";
const SENDERS = { buyer: buyer.address, seller: seller.address, outsider: OUTSIDER };
const ACCOUNTS = { buyer, seller };

const publicClient = createPublicClient({ transport: http(RPC) });
const wallets = {
  buyer: createWalletClient({ account: buyer, transport: http(RPC) }),
  seller: createWalletClient({ account: seller, transport: http(RPC) }),
};

const HANDLE = "0x0000000000000000000000000000000000000000000000000000000000000000";
const now = () => BigInt(Math.floor(Date.now() / 1000));

// The sessions to aim at are read from the chain rather than written down here. An id pinned in this
// file goes stale when its session is closed or the vault is redeployed, and the attack is then refused
// for being too late instead of for the rule it tries to break. Newest first.
const SESSIONS = await (async () => {
  const count = await publicClient.readContract({ address: VAULT, abi: ABI, functionName: "sessionCount" });
  const all = Array.from({ length: Number(count) }, (_, i) => count - BigInt(i)).map(async (id) => ({
    ...(await publicClient.readContract({ address: VAULT, abi: ABI, functionName: "getSession", args: [id] })),
    id,
  }));
  return Promise.all(all);
})();
/** Not closed yet, so its key is still taken and its access list can still be refreshed. */
const OPEN = SESSIONS.find((session) => !session.closed && session.buyer === buyer.address);
/** Any session at all on an API the seller owns, for the refund that names one. */
const SOLD = await (async () => {
  for (const session of SESSIONS) {
    const api = await publicClient.readContract({
      address: VAULT,
      abi: ABI,
      functionName: "getApi",
      args: [session.apiId],
    });
    if (api.owner === seller.address) return session;
  }
  return undefined;
})();
/** Revoked and not closed yet, for the double-revoke attack. */
const REVOKED = SESSIONS.find(
  (session) => !session.closed && session.revokedAt !== 0n && session.buyer === buyer.address,
);
const ids = (n) => Array.from({ length: n }, (_, i) => BigInt(i + 1));
const handles = (n) => Array.from({ length: n }, () => HANDLE);
const long = "x".repeat(257);

const attacks = [
  // I8: only the API's settler may settle, only its owner may change it or refresh its ACL.
  {
    id: "A1",
    inv: "I8",
    sender: "buyer",
    what: "settle a batch on an API the caller does not settle for",
    expect: "NotSettler",
    fn: "settle",
    args: [1n, [1n], [HANDLE], "0x00"],
  },
  {
    id: "A2",
    inv: "I8",
    sender: "buyer",
    what: "repoint another seller's API at a settler of your own",
    expect: "NotApiOwner",
    fn: "updateApi",
    args: [1n, "0x558dE301eAf2E06f8e3E96723b09d19560A93837", 1000n, true],
  },
  {
    id: "A3",
    inv: "I8",
    sender: "buyer",
    what: "refresh the ACL of a session whose API you do not own",
    expect: "NotApiOwner",
    fn: "refreshAcl",
    args: [OPEN?.id ?? 0n],
    skipWhen: OPEN === undefined,
    skipReason: "every session on this vault is closed, so there is no access list to refresh",
  },
  {
    id: "A4",
    inv: "I8",
    sender: "seller",
    what: "revoke a buyer's session as the seller being paid",
    expect: "NotBuyer",
    fn: "revokeSession",
    args: [OPEN?.id ?? 0n],
  },
  {
    id: "A5",
    inv: "I8",
    sender: "outsider",
    what: "settle as an account with no part in the system",
    expect: "NotSettler",
    fn: "settle",
    args: [1n, [1n], [HANDLE], "0x00"],
  },
  {
    id: "A6",
    inv: "I8",
    sender: "outsider",
    what: "revoke someone else's session as an outsider",
    expect: "NotBuyer",
    fn: "revokeSession",
    args: [OPEN?.id ?? 0n],
  },
  {
    id: "A7",
    inv: "I8",
    sender: "outsider",
    what: "take over an API as an outsider",
    expect: "NotApiOwner",
    fn: "updateApi",
    args: [1n, OUTSIDER, 1n, true],
  },

  // I6: a session's lifecycle cannot be replayed or extended.
  {
    id: "A8",
    inv: "I6",
    sender: "buyer",
    what: "revoke a session that is already revoked, to push its end out",
    expect: "AlreadyRevoked",
    fn: "revokeSession",
    // Whichever session is already revoked, read from the chain. Hard-coding an id meant that on a
    // freshly deployed vault, where nothing is revoked yet, this attack revoked a live session and
    // reported itself as having broken a rule. The precondition was missing, not the guard.
    args: [REVOKED?.id ?? 0n],
    skipWhen: REVOKED === undefined,
    skipReason: "no session on this vault is revoked and still open, so there is nothing to revoke twice",
  },
  {
    id: "A9",
    inv: "I6",
    sender: "buyer",
    what: "close a session id that was never opened",
    expect: "UnknownSession",
    fn: "closeSession",
    args: [999999n],
  },
  {
    id: "A10",
    inv: "I6",
    sender: "seller",
    what: "settle against an API id that was never registered",
    expect: "UnknownApi",
    fn: "settle",
    args: [999999n, [1n], [HANDLE], "0x00"],
  },

  // I2: the settle path's own guards, which keep a settler from charging more than it metered.
  {
    id: "A11",
    inv: "I2",
    sender: "seller",
    what: "settle an empty batch",
    expect: "EmptyBatch",
    fn: "settle",
    args: [1n, [], [], "0x00"],
  },
  {
    id: "A12",
    inv: "I2",
    sender: "seller",
    what: "settle with more session ids than totals",
    expect: "LengthMismatch",
    fn: "settle",
    args: [1n, [1n, 2n], [HANDLE], "0x00"],
  },
  {
    id: "A13",
    inv: "I2",
    sender: "seller",
    what: "settle a batch of 13, one past the FHE compute limit",
    expect: "BatchTooLarge",
    fn: "settle",
    args: [1n, ids(13), handles(13), "0x00"],
  },
  {
    id: "A14",
    inv: "I2",
    sender: "seller",
    what: "settle the same session twice in one batch by sending it unsorted",
    expect: "BatchNotSorted",
    fn: "settle",
    args: [1n, [2n, 1n], [HANDLE, HANDLE], "0x00"],
  },
  {
    id: "A15",
    inv: "I2",
    sender: "seller",
    what: "settle with an empty proof, so a lent handle would pass as a metered total",
    expect: "MissingInputProof",
    fn: "settle",
    args: [1n, [1n], [HANDLE], "0x"],
  },

  // I11: one live session per session key, per buyer and API.
  {
    id: "A16",
    inv: "I11",
    sender: "buyer",
    what: "open a second live session on a key that already has one",
    expect: "KeyInUse",
    fn: "openSession",
    args: [OPEN?.apiId ?? 0n, OPEN?.sessionKey ?? OUTSIDER, HANDLE, HANDLE, "0x00", now() + 86400n],
    skipWhen: OPEN === undefined,
    skipReason: "every session on this vault is closed, so no key is taken",
  },

  // Registry and parameter guards.
  {
    id: "A17",
    inv: "I8",
    sender: "buyer",
    what: "register an API whose settler is the zero address",
    expect: "ZeroAddress",
    fn: "registerApi",
    args: ["attack", "http://127.0.0.1:1/rpc", 1000n, zeroAddress],
  },
  {
    id: "A18",
    inv: "I5",
    sender: "buyer",
    what: "register an API that charges nothing per call",
    expect: "ZeroPrice",
    fn: "registerApi",
    args: ["attack", "http://127.0.0.1:1/rpc", 0n, buyer.address],
  },
  {
    id: "A19",
    inv: "I8",
    sender: "buyer",
    what: "register an API with no name",
    expect: "EmptyName",
    fn: "registerApi",
    args: ["", "http://127.0.0.1:1/rpc", 1000n, buyer.address],
  },
  {
    id: "A20",
    inv: "I8",
    sender: "buyer",
    what: "register an API with a 257 byte endpoint, one past the cap",
    expect: "TextTooLong",
    fn: "registerApi",
    args: ["attack", long, 1000n, buyer.address],
  },
  {
    id: "A21",
    inv: "I8",
    sender: "seller",
    what: "leave an API with no settler at all",
    expect: "ZeroAddress",
    fn: "updateApi",
    args: [1n, zeroAddress, 1000n, true],
  },

  // openSession's public guards, all read before the encrypted cap is touched.
  {
    id: "A22",
    inv: "I6",
    sender: "buyer",
    what: "open a session that has already expired",
    expect: "BadExpiry",
    fn: "openSession",
    args: [1n, OUTSIDER, HANDLE, HANDLE, "0x00", now() - 1n],
  },
  {
    id: "A23",
    inv: "I6",
    sender: "buyer",
    what: "open a session lasting a year, past the 30 day cap",
    expect: "BadExpiry",
    fn: "openSession",
    args: [1n, OUTSIDER, HANDLE, HANDLE, "0x00", now() + 31536000n],
  },
  {
    id: "A24",
    inv: "I6",
    sender: "buyer",
    what: "open a session against an API id that was never registered",
    expect: "UnknownApi",
    fn: "openSession",
    args: [999999n, OUTSIDER, HANDLE, HANDLE, "0x00", now() + 86400n],
  },

  // I7: a withdrawal of nothing is refused, and refused the same way for everyone.
  {
    id: "A25",
    inv: "I7",
    sender: "outsider",
    what: "withdraw a balance that was never deposited",
    expect: "NothingToWithdraw",
    fn: "withdraw",
    args: [],
  },
  {
    id: "A26",
    inv: "I7",
    sender: "outsider",
    what: "withdraw revenue that was never earned",
    expect: "NothingToWithdraw",
    fn: "withdrawRevenue",
    args: [],
  },

  // The deposit hook answers to the token and to nobody else.
  {
    id: "A27",
    inv: "I1",
    sender: "buyer",
    what: "credit yourself by calling the deposit hook directly",
    expect: "NotToken",
    fn: "onConfidentialTransferReceived",
    args: [buyer.address, buyer.address, HANDLE, "0x"],
  },

  // A refund spends the seller's own revenue, so nobody else may start one.
  {
    id: "A28",
    inv: "I8",
    sender: "buyer",
    what: "refund yourself out of a seller's revenue",
    expect: "NotApiOwner",
    fn: "refund",
    args: [OPEN?.id ?? 0n, HANDLE, "0x00"],
    skipWhen: OPEN === undefined,
    skipReason: "no session of the buyer's to name",
  },
  {
    id: "A29",
    inv: "I4",
    sender: "seller",
    what: "refund with an empty proof, so a lent handle would pass as an amount",
    expect: "MissingInputProof",
    fn: "refund",
    args: [SOLD?.id ?? 0n, HANDLE, "0x"],
    skipWhen: SOLD === undefined,
    skipReason: "no session on an API of the seller's",
  },
];

function reasonOf(error) {
  for (let e = error; e; e = e.cause) {
    const data = e.data ?? e.raw;
    if (typeof data === "string" && data.startsWith("0x") && data.length >= 10) {
      try {
        const { errorName, args } = decodeErrorResult({ abi: ABI, data });
        return { name: errorName, text: `${errorName}(${(args ?? []).map(String).join(", ")})` };
      } catch {}
    }
    if (e.data?.errorName) {
      const args = (e.data.args ?? []).map(String).join(", ");
      return { name: e.data.errorName, text: args ? `${e.data.errorName}(${args})` : `${e.data.errorName}()` };
    }
  }
  const m = /reverted with the following reason:\s*(.+)/.exec(error?.message ?? "");
  return { name: "", text: m ? m[1].trim() : (error?.shortMessage ?? "no revert data") };
}

// Read the public state before and after, so the run can show it changed nothing. A refused attack
// should leave no trace but the gas, and that is a claim worth checking rather than asserting.
async function snapshot() {
  const read = (functionName, args = []) => publicClient.readContract({ address: VAULT, abi: ABI, functionName, args });
  return {
    apiCount: await read("apiCount"),
    sessionCount: await read("sessionCount"),
    batchCount: await read("batchCount", [1n]),
    buyerBalance: await read("confidentialBalanceOf", [buyer.address]),
    sellerRevenue: await read("confidentialRevenueOf", [seller.address]),
  };
}
const before = await snapshot();

const rows = [];
for (const a of attacks) {
  const from = SENDERS[a.sender];
  const row = { ...a, from };

  // An attack whose setup is not on this vault is reported as not attempted, never as refused and
  // never as a finding. Saying "refused as expected" about a guard that was never reached would be
  // the worst outcome here: a table of green rows that proves less than it claims.
  if (a.skipWhen === true) {
    row.verdict = "NOT ATTEMPTED";
    row.simulated = "skipped";
    row.reason = a.skipReason ?? "precondition not present on this vault";
    rows.push(row);
    console.log(`${a.id.padEnd(4)} ${a.inv.padEnd(4)} ${row.verdict.padEnd(26)} ${row.reason}`);
    continue;
  }

  try {
    await publicClient.simulateContract({ address: VAULT, abi: ABI, functionName: a.fn, args: a.args, account: from });
    row.simulated = "NOT REFUSED";
    row.reason = "";
  } catch (error) {
    const r = reasonOf(error);
    row.simulated = "refused";
    row.reason = r.text;
    row.matched = r.name === a.expect;
  }

  if (SEND && a.sender !== "outsider" && row.simulated === "refused") {
    const data = encodeFunctionData({ abi: ABI, functionName: a.fn, args: a.args });
    const hash = await wallets[a.sender].sendTransaction({
      to: VAULT,
      data,
      gas: 300000n,
      account: ACCOUNTS[a.sender],
      chain: null,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    row.hash = hash;
    row.status = receipt.status;
    row.gasUsed = receipt.gasUsed;
    row.block = receipt.blockNumber;
  }

  const verdict =
    row.simulated === "NOT REFUSED"
      ? "BROKE A RULE"
      : row.matched === false
        ? "refused for another reason"
        : "REFUSED AS EXPECTED";
  row.verdict = verdict;
  rows.push(row);
  console.log(`${a.id.padEnd(4)} ${a.inv.padEnd(4)} ${verdict.padEnd(26)} ${row.reason}`);
}

const after = await snapshot();
const changed = Object.keys(before).filter((k) => before[k] !== after[k]);

const broke = rows.filter((r) => r.verdict === "BROKE A RULE");
const skipped = rows.filter((r) => r.verdict === "NOT ATTEMPTED");
const other = rows.filter((r) => r.verdict === "refused for another reason");
const mined = rows.filter((r) => r.hash);
const fees = mined.reduce((t, r) => t + r.gasUsed, 0n);

const lines = [
  "# Attacks on the live vault",
  "",
  `Re-run and rebuild this file: \`node scripts/attack-testnet.mjs --send\`. Without \`--send\` it simulates`,
  "every attack and sends nothing.",
  "",
  `- Built ${new Date().toISOString().replace("T", " ").slice(0, 19)} UTC against \`${VAULT}\` on BNB Smart Chain testnet (chain 97).`,
  `- Attacks: ${rows.length}. Mined as real transactions: ${mined.length}. Simulated only: ${
    rows.length - mined.length - skipped.length
  }.${skipped.length > 0 ? ` Not attempted: ${skipped.length}.` : ""}`,
  `- **Broke a rule: ${broke.length}. Refused for another reason than expected: ${other.length}.**`,
  `- Gas spent on the mined attacks: ${fees.toLocaleString("en-US")}.`,
  changed.length === 0
    ? "- The vault's public state is identical before and after: the API count, the session count, the first API's batch count, the buyer's balance handle and the seller's revenue handle. The run cost gas and changed nothing else."
    : `- **The vault's state changed during the run: ${changed.join(", ")}.** A refused attack should change nothing, so this needs looking at.`,
  "",
  "A mined row was sent with a fixed gas limit, so it reaches the chain and is refused there: status 0 means",
  "the vault rejected it. Rows attributed to an outsider were simulated with `eth_call` from an address",
  "nobody holds, and nothing was sent: they need no key and no funds, which is the point of them. The two",
  "held keys are the buyer and the seller of the demo listing, so the rows where one attacks the other's",
  "rights are the access-control invariant tested with a real signature rather than a stand-in.",
  "",
  "| id | invariant | what it tries | expected | revert reason | sent as | result | verdict |",
  "| --- | --- | --- | --- | --- | --- | --- | --- |",
];
for (const r of rows) {
  const sent = r.hash
    ? `[tx](${EXPLORER}/tx/${r.hash})`
    : r.sender === "outsider"
      ? "eth_call, nothing sent"
      : "simulated";
  const result = r.hash
    ? `block ${r.block}, gas ${Number(r.gasUsed).toLocaleString("en-US")}, status ${r.status === "success" ? 1 : 0}`
    : "reverted in simulation";
  lines.push(
    `| ${r.id} | ${r.inv} | ${r.what} | \`${r.expect}\` | \`${r.reason}\` | ${sent} | ${result} | ${r.verdict} |`,
  );
}
lines.push(
  "",
  `The invariant ids are the numbered ones in [threat-model.md](threat-model.md). ${
    broke.length === 0
      ? "No attack in this list got through."
      : "An attack got through: see the rows marked BROKE A RULE."
  }`,
  "",
);
// Only a run that actually mined the attacks may replace the published record. Without --send every
// row is a simulation, so writing would have turned a table of 22 receipts into a table of none and
// thrown the evidence away.
const out = SEND ? "docs/live-attacks.md" : "docs/live-attacks.simulated.md";
writeFileSync(out, lines.join("\n"));
console.log(
  `\n${rows.length} attacks, ${broke.length} broke a rule, ${other.length} refused for another reason, ${skipped.length} not attempted.`,
);
console.log(`Mined ${mined.length}, gas ${fees}. Wrote ${out}`);
if (!SEND) console.log("Simulation only: docs/live-attacks.md was left as it is. Pass --send to replace it.");
console.log(changed.length === 0 ? "Public state unchanged by the run." : `STATE CHANGED: ${changed.join(", ")}`);
if (broke.length > 0 || changed.length > 0) process.exitCode = 1;
