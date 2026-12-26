/**
 * The six steps, matching the flows in the architecture doc.
 *
 * Each step says what happens and then what is public about it, because a page that explains a
 * confidential product without saying what leaks at each step is selling rather than explaining.
 */
export interface Step {
  title: string;
  /** Who acts. */
  by: "Buyer" | "App" | "Gate";
  /** The step in a sentence or two. */
  brief: string;
  /** What else there is to know about it, for a reader who asks for more. */
  more: string;
  /** What anyone watching the chain learns at this step. */
  visible: string;
}

export const STEPS: readonly Step[] = [
  {
    title: "Put money in",
    by: "Buyer",
    brief:
      "Convert USDC into cUSDC and move it into the vault. From the deposit on, your balance is an encrypted number.",
    more: "cUSDC is USDC in a confidential token: its transfers hide the amount. Nobody but you is given the right to read your balance in the vault.",
    visible: "The amount you convert is public. The deposit itself is not.",
  },
  {
    title: "Give an app its own budget",
    by: "Buyer",
    brief:
      "Pick an API, a cap and an expiry, and a limit for each day if you like. The app gets one session string and can never spend past them.",
    more: "Your browser encrypts the amounts before they are sent. The vault sets aside the smaller of your cap and your balance. The session string is shown once, and it is the only thing the app needs.",
    visible: "That you opened a session, which API it pays, and when it expires. Not whether it has a daily limit.",
  },
  {
    title: "The app calls the API",
    by: "App",
    brief: "Every request is signed with the session key. No reusable secret ever reaches the seller.",
    more: "The seller's gate checks the signature, counts the call and passes the request on to the same path on the API. It holds no key of yours.",
    visible: "Nothing on chain. The seller sees the calls, because it serves them.",
  },
  {
    title: "Usage settles on chain",
    by: "Gate",
    brief: "The gate submits an encrypted running total. The same batch sent twice charges nothing.",
    more: "The contract charges the difference from what it already recorded. It can never take more than you set aside, or more in one day than a daily limit allows.",
    visible: "Which apps had usage in each batch, and when. Not how much.",
  },
  {
    title: "You revoke, or the app expires",
    by: "Buyer",
    brief: "The gate stops serving the app. After a settlement window, what is left can go back to your balance.",
    more: "It stops a few seconds after a revoke lands, or within about a minute if it loses sight of the chain. The window lets the seller settle calls it has already served. After it, anyone can close the session, and what is left goes to you.",
    visible: "That the session was revoked or expired, and when it closed.",
  },
  {
    title: "Take your money out",
    by: "Buyer",
    brief: "Withdraw your free balance whenever you like. No function, role or upgrade path in NullFetch can stop it.",
    more: "Two things outside NullFetch can. Zama's protocol and the cUSDC token each have a pause and a list of blocked addresses, and the token's owner can upgrade it.",
    visible: "The amount is public again when you convert cUSDC back to USDC.",
  },
];
