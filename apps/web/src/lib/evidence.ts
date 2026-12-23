/**
 * The attack run the landing page quotes.
 *
 * The record is `docs/live-attacks.md`, which `scripts/attack-testnet.mjs` writes. The page ships no
 * markdown, so the figures are repeated here, and a test reads the document and fails if any of them
 * has moved: a claim about a security test is the last thing that should go stale quietly.
 */
export const ATTACK_RUN = {
  date: "22 December 2026",
  tried: 27,
  mined: 22,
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
    tx: "0x01f8ac1e2e56398802e64e1b83ff813546c3c1c32990ab0c3c7c203d48f1c077",
  },
  {
    tried: "Revoke a buyer's session as the seller",
    error: "NotBuyer",
    tx: "0x91fb4c2f9f724b187b3327f93688fa3c673a64da8b210dd9694fbd7e3bd381c1",
  },
  {
    tried: "Revoke twice, to push the end date out",
    error: "AlreadyRevoked",
    tx: "0xe967d8506914a0e4ea87b63612fb495cc42b48572d88054151a956702c3bb92e",
  },
  {
    tried: "Settle 13 sessions, one past the limit",
    error: "BatchTooLarge",
    tx: "0xb75a8a8365b5d6769ef30bd665a1a321a9618cbfdfb49029c3cd313e81a7c493",
  },
  {
    tried: "Settle with an empty proof",
    error: "MissingInputProof",
    tx: "0x54bb7d9444c27b10ba667b115d54b62ebb9c2a5cba246a285df14da9e715c8d2",
  },
  {
    tried: "Credit yourself by calling the deposit hook",
    error: "NotToken",
    tx: "0x040333469984a0b8eb1298f1b9cd8ff89eab199571eddf7ea6785a086c3ddc51",
  },
];
