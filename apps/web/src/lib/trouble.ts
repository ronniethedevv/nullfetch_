/**
 * What can go wrong for someone who pays for calls, and what they can do then.
 *
 * Each answer is one the contract or the gate gives by itself, except the refund, which is up to the seller and says
 * so. Short, because this is read when something has already gone wrong.
 */
export const TROUBLE: readonly { what: string; then: string }[] = [
  {
    what: "No answer",
    then: "If the API fails, the gate does not charge. If your own connection drops first, the call may still count.",
  },
  {
    what: "A wrong answer",
    then: "For ten minutes, the app can fetch a receipt signed by the seller. It proves what was answered. A refund is up to the seller.",
  },
  {
    what: "The cost looks too high",
    then: "It can never pass the budget you gave the app. Your page shows what was really taken, and you can revoke the app at any time.",
  },
  {
    what: "The seller disappears",
    then: "Revoke the app. Two hours later you can return what is left to your balance. You do not need the seller for it.",
  },
  {
    what: "You want to stop",
    then: "Revoke the app. The gate stops serving it within about a minute. Your other apps keep working.",
  },
];
