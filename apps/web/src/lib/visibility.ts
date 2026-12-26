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
    note: "The smaller of the cap you chose and your balance at the time. The settler needs it to know when to stop.",
  },
  {
    what: "What that app has spent so far",
    readers: ["you", "the settler key of the API that app pays"],
    note: "The settler counted it, so it knows before the chain does.",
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
    note: "Only the token contract can use it, for the length of one call.",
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
 * The limits of the table above, which matter as much as the table.
 *
 * It bounds who the contract lets in. It cannot bound what someone who is let in then does.
 */
export const TABLE_CAVEATS: readonly string[] = [
  "Anyone who can read a value can pass that right on, or simply say the number out loud.",
  "The seller picks the settler key and can change it later. The old key keeps what it could already read, because a grant cannot be taken back.",
  "A threshold of Zama's KMS nodes can decrypt, which is how the protocol works.",
  `No function, role or upgrade in NullFetch can add ${NEVER_GRANTED.slice(0, -1).join(", ")} or ${NEVER_GRANTED.at(-1)} to any row.`,
];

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
  body?: string;
  items?: readonly string[];
}

export const NETWORK: readonly NetworkPart[] = [
  {
    title: "What is routed",
    items: [
      "Calls from the agent console.",
      "This app's reads of the chain, once you turn on private routing on the buyer's pages.",
    ],
  },
  {
    title: "What is not routed",
    items: [
      "Calls by the MCP server and the helper, the two tools that run on your own machine. The seller sees that machine's address.",
      "Transactions you approve in a wallet. It uses its own connection.",
      "Encrypting and decrypting, which go through Zama's relayer. Its client offers no way to route them.",
    ],
  },
  {
    title: "What the mixnet hides",
    body: "Where a request came from. The seller's server and the service the chain is read through see the address of the mixnet's exit instead of yours. The exit sees which host you reached, and neither what you sent nor what came back.",
  },
  {
    title: "What it does not hide",
    body: "Anything on chain. Who opened a session and which API it pays are public whatever route the calls take.",
  },
  {
    title: "What it costs",
    body: "Time. The first connection takes several seconds, and every routed call is slower than a direct one. One that times out on your side may still have been served and charged, so nothing retries a paid call by itself.",
  },
];

export interface Limitation {
  title: string;
  detail: string;
}

/** The known limitations, in the same words the architecture doc uses, written for a reader. */
export const LIMITATIONS: readonly Limitation[] = [
  {
    title: "Converting in and out is public",
    detail:
      "Amounts are private while they stay in cUSDC. Anyone watching both conversions at one address learns the total that passed through in between. Leaving a balance wrapped is what keeps it private.",
  },
  {
    title: "Metering is trusted, up to the limit you set",
    detail:
      "Inside what you set aside, the seller's count of your calls is what settles. The contract guarantees that it never takes more than that, nor more in a day than a daily limit you set. You can check the count: each answer says what the call cost, the agent tools and the helper add that up, and this app shows what was taken.",
  },
  {
    title: "A receipt shows what was answered, not that it was right",
    detail:
      "For ten minutes after an answer, an app can fetch a receipt that the seller signed: the request, the status, the cost, a hash of the answer and what the app has cost so far. A seller can pay you back from it. Whether they do is up to them, and nobody here decides who is right.",
  },
  {
    title: "Revoking is not instant",
    detail:
      "The gate stops serving an app a few seconds after the revoke lands on chain. If it cannot read the chain, it takes no calls at all once the last block it read is a minute old. The contract does not check when a call was made, so a seller running a changed gate could go on counting, up to what you set aside.",
  },
  {
    title: "A daily limit goes by when usage is settled",
    detail:
      "The chain does not know when a call was made. What an app uses just before midnight UTC can count towards the next day, and then less of that day is left. No day is ever charged past its limit.",
  },
  {
    title: "Settlement timing narrows a guess",
    detail:
      "Each batch names which apps had usage. With a public price per call and a settlement triggered by amount, someone counting an app's settlements can bound its spending to within one batch.",
  },
  {
    title: "An app can work out its own limit",
    detail:
      "Whoever holds a session key can spend until the gate refuses, and the price per call is public, so they learn the limit to within one call.",
  },
  {
    title: "The seller can change the settler key",
    detail:
      "The new key can then read your set-aside and spending on apps that pay that seller. The old one keeps what it could already read. Revoking the app stops any further spending, so nothing new is added for either to read.",
  },
  {
    title: "The agent console's policy does not stop a WebSocket",
    detail:
      "It keeps the seller's host out of every ordinary request the page can make. It has to allow WebSockets for the mixnet's own gateways, so page code that opened one straight to the seller would reach it, and the leak guard would not see it. Nothing in the console opens one.",
  },
  {
    title: "Sending the token in any other way loses it",
    detail:
      "cUSDC sent to the vault outside the deposit path in the app is not credited to anyone and cannot be swept out.",
  },
];
