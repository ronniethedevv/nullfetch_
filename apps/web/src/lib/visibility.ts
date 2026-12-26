/**
 * What is encrypted, what is public, and what the network layer does and does not cover.
 *
 * The copy lives here rather than inside the screen so that it can be checked. The first table is
 * the "who can decrypt what" table from the architecture doc, which is binding: the contract grants
 * exactly those rights and nothing else. A test asserts the shape of it, so that a row gaining a
 * reader it should not have fails the build rather than quietly shipping as a sentence on a page.
 */

/** A row of the first table: one encrypted value and everyone the contract lets read it. */
export interface VisibilityRow {
  /** The value, named the way a person would name it. */
  what: string;
  /** Everyone the contract grants. Empty means no account can read it at all. */
  readers: readonly string[];
  /** Why, when the row needs it. */
  note?: string;
}

/** Everyone who is never granted anything, named so the page can say it plainly. */
export const NEVER_GRANTED: readonly string[] = [
  "NullFetch",
  "the deployer",
  "any admin",
  "other buyers",
  "other sellers",
];

export const ENCRYPTED_VALUES: readonly VisibilityRow[] = [
  {
    what: "Your balance in the vault",
    readers: ["you"],
  },
  {
    what: "What you set aside for one app",
    readers: ["you", "the settler key of the API that app pays"],
    note: "The settler needs it to know when an app has reached its limit. It learns the smaller of the cap you chose and your balance at the time, for that app only.",
  },
  {
    what: "What that app has spent so far",
    readers: ["you", "the settler key of the API that app pays"],
    note: "The settler metered it, so it already knows the figure before the chain does.",
  },
  {
    what: "The most that app may spend in a day, and what it may reach today",
    readers: ["you", "the settler key of the API that app pays"],
    note: "Every app has these two numbers, whether or not you set a daily limit. Only the two of you can tell which.",
  },
  {
    what: "A seller's revenue",
    readers: ["that seller"],
  },
  {
    what: "An amount while it is moving between the vault and the token",
    readers: [],
    note: "The right to read it is granted to the token contract for the length of one call and to no account at all.",
  },
];

/**
 * The table's columns, when it is drawn as a grid of dots.
 *
 * `reader` is the exact wording a row uses for that party. The last column has none, because nobody
 * outside the first three is ever granted a value. A test checks that every reader a row names has a
 * column, so rewording one cannot quietly drop it off the page.
 */
export const READER_COLUMNS: readonly { label: string; reader?: string }[] = [
  { label: "You", reader: "you" },
  { label: "Seller's settler key", reader: "the settler key of the API that app pays" },
  { label: "Seller's account", reader: "that seller" },
  { label: "Everyone else" },
];

/** Which columns can read a row, in column order. */
export function readableBy(row: VisibilityRow): boolean[] {
  return READER_COLUMNS.map((column) => column.reader !== undefined && row.readers.includes(column.reader));
}

/**
 * The limit of the table above, which matters as much as the table.
 *
 * It bounds who the contract lets in. It cannot bound what someone who is let in then does.
 */
export const TABLE_CAVEAT =
  "This is what the contract grants. It is not a promise about where a number ends up: anyone who can read a value can pass that right on, or simply say the number out loud. The rows name roles, not addresses, and one of those roles is filled by the API owner: they choose the settler key and can point it at a different address later, which grants that address the same rows on their own sessions. The address it replaced keeps what it was already granted, because a grant cannot be taken back. What no function, role or upgrade in NullFetch can do is add NullFetch, the deployer, any admin, other buyers or other sellers to any row above.";

/** Everything that is public on chain, whatever route the calls take. */
export const PUBLIC_FACTS: readonly string[] = [
  "Which address deposited, opened an app, revoked one or withdrew, and when.",
  "Which API each app pays, and the address that registered it.",
  "The price per call. It is the only money value in NullFetch that is not encrypted.",
  "Which apps had usage in each settlement batch, and when the batch landed.",
  "Which apps a seller has given money back for, and when. Not how much.",
  "The amount you convert into cUSDC, and the amount you convert back out.",
];

export interface NetworkPart {
  title: string;
  body: string;
  items?: readonly string[];
}

export const NETWORK: readonly NetworkPart[] = [
  {
    title: "What the mixnet hides",
    body: "Where a request came from. Calls sent through Nym leave the mixnet at an exit gateway, so the seller's server and the RPC provider see that gateway's address instead of yours. The connection is encrypted end to end inside the tunnel, so the exit sees which host you reached, not what you sent or what came back.",
  },
  {
    title: "What it does not hide",
    body: "Anything on chain. A session's buyer address and which API it pays are public whatever route the calls take. Routing changes who sees your network address; it changes nothing about the ledger.",
  },
  {
    title: "What is not routed",
    body: "Three things, and the app does not pretend otherwise:",
    items: [
      "Calls by the MCP server and the helper, the two tools that run on your own machine. The seller sees that machine's address.",
      "Transactions you approve in a browser wallet. The wallet uses its own connection and the page cannot route it.",
      "Calls to Zama's relayer, which encrypt your inputs and decrypt your own values. Its client offers no way to supply a different fetch, and patching the global one to force it would be a change made behind your back.",
    ],
  },
  {
    title: "What it costs",
    body: "Time. The first connection takes several seconds and every routed call is slower than a direct one. A routed call that times out on your side may still have been served and charged, so nothing retries a paid call by itself.",
  },
];

export interface Limitation {
  title: string;
  detail: string;
}

/** The known limitations, in the same words the architecture doc uses, written for a reader. */
export const LIMITATIONS: readonly Limitation[] = [
  {
    title: "Wrapping in and out is public",
    detail:
      "Amounts are private while they stay in cUSDC. The conversion in and the conversion out are both public, so anyone watching both ends of one address learns the total that passed through in between. Leaving a balance wrapped is what keeps it private.",
  },
  {
    title: "An app can work out its own limit",
    detail:
      "Whoever holds a session key can spend until the gate refuses, and the price per call is public, so they learn the limit to within one call. Any metered service tells the party using it where its limit is.",
  },
  {
    title: "Settlement timing narrows a guess",
    detail:
      "Each batch names which apps had usage. With a public price per call and a settlement triggered by amount, someone counting an app's settlements can bound its spending to within one batch. Padding every batch to a fixed size and schedule would fix this and costs more than this design has.",
  },
  {
    title: "The API owner picks the settler key, and can change it",
    detail:
      "The settler reads your set-aside and your spending on apps that pay that API. The owner of the API sets that address when they list and can replace it afterwards, then re-grant it session by session. The address it replaced keeps the rights it already had: the contract has no way to take a grant back. Revoking the app is what ends the access that matters, because it stops any further spending.",
  },
  {
    title: "The agent console's policy does not stop a WebSocket",
    detail:
      "The console's content security policy keeps the seller's host out of everything HTTP shaped: fetch, XHR, images, scripts, forms and frames. It has to allow wss: for the mixnet's own gateways, and wss: matches any host, so page code that opened a WebSocket straight to the seller would reach it. The leak guard does not see WebSocket either; it wraps fetch and XMLHttpRequest. Nothing in the console opens one, but the policy is not what stops it.",
  },
  {
    title: "Revoking is not instant",
    detail:
      "The gate stops serving an app a few seconds after the revoke lands on chain. If it cannot read the chain, it takes no calls at all once the last block it read is a minute old. The contract does not check when a call was made, so a seller running a changed gate could go on counting, up to what you set aside.",
  },
  {
    title: "Metering is trusted, up to the limit you set",
    detail:
      "Inside what you set aside, the seller's count of your calls is what settles. What the contract guarantees is that it can never take more than that figure, nor more in a day than a daily limit you set. You can check the count: each answer says what the call cost, the agent tools and the helper add that up, and this app shows what was taken.",
  },
  {
    title: "A receipt shows what was answered, not that it was right",
    detail:
      "For ten minutes after an answer, an app can fetch a receipt that the seller signed: the request, the status, the cost, a hash of the answer and what the app has cost so far. A seller can pay you back from it. Whether they do is up to them. Nobody here decides who is right.",
  },
  {
    title: "A daily limit goes by when usage is settled",
    detail:
      "The chain does not know when a call was made. What an app uses just before midnight UTC can count towards the next day, and then less of that day is left. No day is ever charged past its limit.",
  },
  {
    title: "Sending the token in any other way loses it",
    detail:
      "cUSDC sent to the vault outside the deposit path in the app is not credited to anyone and cannot be swept out.",
  },
];
