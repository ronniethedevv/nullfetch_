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
  /** The step in a sentence or two, for the landing page. `body` is the full account. */
  brief: string;
  body: string;
  /** What anyone watching the chain learns at this step. */
  visible: string;
}

export const STEPS: readonly Step[] = [
  {
    title: "Put money in",
    by: "Buyer",
    brief:
      "Convert USDC into cUSDC and move it into the vault. From the deposit on, your balance is an encrypted number.",
    body: "You convert USDC into cUSDC, a confidential token, and move it into the vault. From the deposit onwards your balance is an encrypted number that only you can read.",
    visible: "The amount you convert is public. The deposit itself is not.",
  },
  {
    title: "Give an app its own budget",
    by: "Buyer",
    brief:
      "Pick an API, a cap and an expiry, and a limit for each day if you like. The app gets one session string and can never spend past them.",
    body: "You choose an API, a cap and an expiry, and if you like the most the app may spend in one day. The amounts are encrypted in your browser before they are sent, and the vault sets aside the smaller of your cap and your balance. You get a session string once. It is the only thing the app needs, and it can never spend more than that set-aside.",
    visible: "That you opened a session, which API it pays, and when it expires. Not whether it has a daily limit.",
  },
  {
    title: "The app calls the API",
    by: "App",
    brief: "Every request is signed with the session key. No reusable secret ever reaches the seller.",
    body: "Every request is signed with the session key. The seller's gate checks the signature, counts the call and passes the request on to the same path on the API. No reusable secret ever reaches the seller, and the gate holds no key of yours.",
    visible: "Nothing on chain. The seller sees the calls, because it serves them.",
  },
  {
    title: "Usage settles on chain",
    by: "Gate",
    brief: "The gate submits an encrypted running total. The same batch sent twice charges nothing.",
    body: "The gate submits each app's running total, encrypted. The contract charges the difference from what it already recorded, so the same batch submitted twice charges nothing, and it can never take more than you set aside, or more in one day than a daily limit allows.",
    visible: "Which apps had usage in each batch, and when. Not how much.",
  },
  {
    title: "You revoke, or the app expires",
    by: "Buyer",
    brief: "The gate stops serving the app. After a settlement window, what is left returns to your balance.",
    body: "The gate stops serving a revoked app a few seconds after the revoke lands, or within about a minute if it loses sight of the chain. A settlement window then runs, so an outage cannot cost the seller the calls it already served. After it closes, anyone can close the session and whatever is left returns to your balance.",
    visible: "That the session was revoked or expired, and when it closed.",
  },
  {
    title: "Take your money out",
    by: "Buyer",
    brief: "Withdraw your free balance whenever you like. No function, role or upgrade path can stop it.",
    body: "You withdraw your free balance whenever you like. No function, role or upgrade path in NullFetch can stop you withdrawing what is yours.",
    visible: "The amount is public again when you convert cUSDC back to USDC.",
  },
];
