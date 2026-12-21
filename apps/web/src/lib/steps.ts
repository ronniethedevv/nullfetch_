/**
 * The six steps, matching the flows in the architecture doc.
 *
 * Each step says what happens and then what is public about it, because a page that explains a
 * confidential product without saying what leaks at each step is selling rather than explaining.
 */
export interface Step {
  title: string;
  body: string;
  /** What anyone watching the chain learns at this step. */
  visible: string;
}

export const STEPS: readonly Step[] = [
  {
    title: "Put money in",
    body: "You convert USDC into cUSDC, a confidential token, and move it into the vault. From the deposit onwards your balance is an encrypted number that only you can read.",
    visible: "The amount you convert is public. The deposit itself is not.",
  },
  {
    title: "Give an app its own budget",
    body: "You choose an API, a cap and an expiry. The cap is encrypted in your browser before it is sent, and the vault sets aside the smaller of your cap and your balance. You get a session string once. It is the only thing the app needs, and it can never spend more than that set-aside.",
    visible: "That you opened a session, which API it pays, and when it expires.",
  },
  {
    title: "The app calls the API",
    body: "Every request is signed with the session key. The seller's gate checks the signature, counts the call and passes the request through to the API unchanged. No reusable secret ever reaches the seller, and the gate holds no key of yours.",
    visible: "Nothing on chain. The seller sees the calls, because it serves them.",
  },
  {
    title: "Usage settles on chain",
    body: "The gate submits each app's running total, encrypted. The contract charges the difference from what it already recorded, so the same batch submitted twice charges nothing, and it can never take more than you set aside.",
    visible: "Which apps had usage in each batch, and when. Not how much.",
  },
  {
    title: "You revoke, or the app expires",
    body: "The gate stops serving a revoked app within one polling interval. A settlement window then runs, so an outage cannot cost the seller the calls it already served. After it closes, anyone can close the session and whatever is left returns to your balance.",
    visible: "That the session was revoked or expired, and when it closed.",
  },
  {
    title: "Take your money out",
    body: "You withdraw your free balance whenever you like. No function, role or upgrade path in NullFetch can stop you withdrawing what is yours.",
    visible: "The amount is public again when you convert cUSDC back to USDC.",
  },
];
