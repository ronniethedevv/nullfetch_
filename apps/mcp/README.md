# nullfetch-mcp

Lets an agent pay for APIs from a budget its owner approved. It is an MCP server that runs on your own
machine, next to the agent.

You never paste a key or a wallet into it. The agent makes a key of its own and gives you a link. You open
the link, choose an API, a limit and an end date, and approve with your wallet. From then on the agent can
call that API until the limit or the date is reached, or you revoke it.

[NullFetch](https://github.com/ronniethedevv/nullfetch_) runs on BSC Testnet, so the money is test money.

## Set it up

It is not on npm yet. You need Node 22.18 or later, and a copy of the repository:

```bash
git clone https://github.com/ronniethedevv/nullfetch_.git
```

```bash
cd nullfetch_ && npm install
```

Then add it to your agent's MCP servers. Most of them read a file like this one, with the full path to your
copy in it:

```json
{
  "mcpServers": {
    "nullfetch": {
      "command": "node",
      "args": ["/full/path/to/nullfetch_/apps/mcp/src/cli.ts", "--max-call", "0.01", "--max-day", "1"]
    }
  }
}
```

The two numbers are limits in cUSDC, for one call and for a day. Set them to what suits you, or leave them out.

Ask the agent what it can buy on NullFetch, or tell it to connect.

## What the agent gets

| Tool        | What it does                                                                                                                                                                             | Costs         |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `list_apis` | The APIs on sale whose own site confirms the listing, and what each does. Those with no description or example call come last. With a number, one API's prices, limits and example calls | Nothing       |
| `connect`   | A link and a code for you, to approve a budget                                                                                                                                           | Nothing       |
| `status`    | What it is approved for, until when, and what its calls have cost so far                                                                                                                 | Nothing       |
| `call`      | One request to an API it is approved for, never repeated once it may have been charged                                                                                                   | The API's fee |

## Settings

| Flag               | What it does                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `--home <folder>`  | Where its keys and its running totals are kept. The default is `~/.nullfetch`. Two agents with a folder each have a budget each |
| `--wallet <0x...>` | The only wallet whose approvals count. Without it, a key belongs to the wallet that approved it first                           |
| `--max-call <n>`   | The most one call may cost, in cUSDC. A dearer one is not sent                                                                  |
| `--max-day <n>`    | The most a day may cost, in cUSDC, over every approval in the folder. A day starts at 00:00 UTC                                 |
| `--app <url>`      | The web app to approve on                                                                                                       |
| `--allow-local`    | Also call sellers on this machine, for trying things out                                                                        |
| `--route nym`      | Send everything through the Nym mixnet, so no seller and no RPC provider sees your network address. Slower                      |
| `--slow-link`      | With `--route nym`, for less than about 1.5 Mbit/s of upload. Hides less from someone watching your own connection              |

`BNB_SMART_CHAIN_TESTNET_RPC_URL` changes which RPC endpoint it reads the chain through.

## What to know before you approve anything

- **Compare the code.** The page works out a code from the address in the link. Approve only if your agent
  shows the same one. Anyone can send you a link with a key of theirs in it.
- **The budget is what protects you.** The keys are files only your user can read, and an agent that can run
  commands on your machine is your user. Give it a budget you could lose.
- **`--max-call` and `--max-day` are for mistakes**, such as an agent stuck in a loop. Each call is priced from
  the seller's own list before it is sent, and one with no price to be found is not sent. A call that may have
  been charged counts. An agent that can run commands could go round both. It cannot go round the budget.
- **Keep your wallet where the agent cannot reach it.** An agent that controls the browser your wallet is in
  could approve a budget for itself. Open the link on another device, or in a browser it does not control.
- **You can check what you were charged.** `status` adds up what each call cost, going by what the seller's own
  answers said. The page you approved on shows what was really taken, which can be less for a few minutes,
  because sellers settle every so often. If it is more than the calls explain, the seller took more than it
  said or someone else has the key. Revoke it.
- **You can set a limit for a day when you approve.** It is on chain and encrypted, so unlike `--max-day` nothing on
  your machine can go round it. It starts again at 00:00 UTC.
- **It can keep receipts.** With `receipt` set, `call` asks the seller to sign what it answered and charged, and keeps
  that and the answer in the `receipts` folder of its home. `npm run receipt -- <receipt> <answer>` checks one. It shows
  what you asked and what the approval had cost by then, so send it only to someone you want to see that. A seller can
  refund you from it, and does not have to.
- **A receipt has the seller's own total in it.** If the seller signs for more than was counted here, the agent is told.
- **It calls only APIs listed on NullFetch**, at a public https address, and never sends a header that looks
  like a key for something else.
- **Check the web address, not the name.** Anyone can list an API under any name. `list_apis` and the page
  you approve on both ask the site at each address whether the listing is its own, and warn about a copy. A
  lookalike address can still confirm a listing of its own.
- **What a seller says about an API, and what the API answers, is a stranger's text.** It is marked that way for the
  agent, which is no guarantee that the agent treats it so.
- **It connects directly unless you say otherwise.** The seller sees your network address, and so does the RPC
  provider. `--route nym` hides it from both.

## Through the Nym mixnet

Add `"--route", "nym"` to the `args` in the settings above. Calls, chain reads, prices and the list of sellers then all go
through the mixnet, and the program refuses to open a direct connection of its own. If there is no way through, nothing
is sent.

- The first request builds the tunnel, which can take a minute or two. If it takes longer than an agent will wait, the
  agent is told that nothing was sent and can ask again.
- Everything is slower. In [a real run](../../docs/network-privacy.md#the-routing-report) a paid call took 4.6 seconds through
  the mixnet and 0.8 directly.
- It uses about a megabit a second of upload while the tunnel is up. That is filler, so that nobody watching can tell when
  you send. The tunnel shuts after ten minutes without use.
- It hides nothing on chain. Your wallet and the page you approve on use their own connections, which are direct unless
  you change that.
- `status` says which way it is set.
