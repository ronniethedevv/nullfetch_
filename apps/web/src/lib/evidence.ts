/**
 * The attack run the landing page quotes.
 *
 * The record is `docs/live-attacks.md`, which `scripts/attack-testnet.mjs` writes. The page ships no
 * markdown, so the figures are repeated here, and a test reads the document and fails if any of them
 * has moved: a claim about a security test is the last thing that should go stale quietly.
 */
export const ATTACK_RUN = {
  date: "25 December 2026",
  tried: 29,
  mined: 24,
  brokeARule: 0,
} as const;

export interface Attack {
  /** What was tried, in plain words. */
  tried: string;
  /** The error the vault refused it with. */
  error: string;
  /** The transaction that was refused, so a reader can check it. */
  tx: string;
}

/** Six of the mined ones, each stopped by a different rule. */
export const ATTACKS: readonly Attack[] = [
  {
    tried: "Settle for an API you do not run",
    error: "NotSettler",
    tx: "0x5629381ad64d89e5a0b3835f26dc081602d051d02009fbb724004da377829dd0",
  },
  {
    tried: "Revoke a buyer's session as the seller",
    error: "NotBuyer",
    tx: "0xbadffe2828249239b5bd7f09675735a08d7b44bf9358843ad7aac3f74d12765e",
  },
  {
    tried: "Revoke twice, to push the end date out",
    error: "AlreadyRevoked",
    tx: "0x1638b5cf3ee4aa31406ecd13fc38d6773df1bf14ef611c31a0ca4bacfb5384c9",
  },
  {
    tried: "Settle 13 sessions, one past the limit",
    error: "BatchTooLarge",
    tx: "0xec5a175201716b237914dace78c1312963d3fd23f37fe880ec8e84ffaee4b5ba",
  },
  {
    tried: "Settle with an empty proof",
    error: "MissingInputProof",
    tx: "0x30f16a2d52349b15f0e89c98478102ef0136737098603259f968ec47b326e601",
  },
  {
    tried: "Credit yourself by calling the deposit hook",
    error: "NotToken",
    tx: "0x3bfbc4247879d5412d973de084cca7dbe49f7d5cfe319eed05c77d93ca29d7b0",
  },
];
