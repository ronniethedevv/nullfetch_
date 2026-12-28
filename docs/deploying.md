# Deploying

Two things get deployed: the web app, which is static but for one small function, and a seller's gate, which is a long-running
Node process. The contract is already on BSC testnet and needs nothing further.

## The web app

A Vite build and one server function, `apps/web/api/providers.ts`. The function asks the address of every
listing which listing is its own, which is how the app
[tells a provider from a copy](../README.md#telling-a-provider-from-a-copy). It holds no key and stores
nothing. Vercel finds it by its folder. On a host that does not run it, everything else works, no listing is
confirmed, and the app says that the check could not be made.

`apps/web/vercel.json` carries the agent console's content
security policy, which has to be served as a header rather than declared in the page, because a
policy in a meta tag cannot carry `frame-ancestors`.

Build command `npm run build --workspace apps/web`, output `apps/web/dist`, root directory the
repository root rather than `apps/web`, because the build reads `deployments.json` at the root.

Two variables are read at build time. The function reads the first one too, at run time:

| Variable                  | What it is                                                 |
| ------------------------- | ---------------------------------------------------------- |
| `VITE_RPC_URL`            | A BSC testnet JSON-RPC endpoint the browser may call       |
| `VITE_DEMO_SELLER_ORIGIN` | The seller's bare origin, which prefills the agent console |

`VITE_DEMO_SELLER_ORIGIN` is for a seller of your own. Without it the console uses `demoSeller` in
`deployments.json`, which is the seller this project runs and the listing it serves.

## A seller's gate

The gate runs next to an API that already exists and forwards paid requests to it:

```bash
npm run gate
```

It reads its settings from the environment, or from a file called `.env` in the repository root. The
demo seller, `npm run dev:demo-rpc`, is the same gate with one JSON-RPC endpoint behind it.

`apps/demo-rpc/Dockerfile` builds an image of either, which any container host can run. Build it from
the repository root, because each is one workspace of an npm workspace tree and the install needs the
root lockfile:

```bash
docker build -f apps/demo-rpc/Dockerfile --target gate -t nullfetch-gate .
```

```bash
docker build -f apps/demo-rpc/Dockerfile -t nullfetch-seller .
```

`apps/demo-rpc/fly.toml` is one worked example of a host, and the `deploy-seller` workflow puts it there. Fly is there because it gives a
persistent volume on the free tier, which the next section explains the need for. Nothing in the
image is specific to it.

### Settings

Required, and the process refuses to start without any of them:

| Variable                          | What it is                                                        |
| --------------------------------- | ----------------------------------------------------------------- |
| `NF_API_ID`                       | The registry id of the listing this process serves                |
| `NF_PUBLIC_ORIGIN`                | The bare origin buyers sign, port included, with no path          |
| `BNB_SMART_CHAIN_TESTNET_RPC_URL` | The endpoint the gate reads the vault through                     |
| `SETTLER_PRIVATE_KEY`             | The key that signs `settle`, funded with a little tBNB            |
| `TRANSPORT_KEY_DERIVATION_SECRET` | At least 32 random bytes, `openssl rand -hex 32`, and kept stable |

And what is behind it. The first two are for the gate, the last for the demo seller:

| Variable                | What it is                                                                   |
| ----------------------- | ---------------------------------------------------------------------------- |
| `NF_UPSTREAM_URL`       | Your API's base address. The path and query a buyer asks for are added to it |
| `NF_ROUTES`             | What buyers may call, and its price: `GET /v1/*, POST /v1/search x5`         |
| `DEMO_UPSTREAM_RPC_URL` | The one JSON-RPC endpoint the demo seller sends every call to                |

`NF_PUBLIC_ORIGIN` is the one that catches people. The gate compares it byte for byte against the
origin each request was signed over, so a path, a trailing slash or a mismatched port rejects every
request with a 401 and the logs say only that the signature did not verify.

It has to be the origin of `NF_API_ID`'s registered endpoint, because that is what buyers sign.
**Register the listing for the address you will serve on, and do it before you deploy.** A
listing's endpoint is written once by `registerApi`; `updateApi` changes the settler, the price and
the active flag, and nothing changes the endpoint, so a seller that moves needs a new listing
rather than an edit. The demo listings on chain 97 are registered at `127.0.0.1` for local runs, and
cannot be served from a host.

The seller reads the listing at startup and refuses to start when the two disagree, naming both
values. That check is there because the alternative is a process that looks healthy and rejects
every paid request.

The rest have defaults, and the image sets the three that a container has to change:

| Variable                | Default        | In the image |
| ----------------------- | -------------- | ------------ |
| `NF_HOST`               | `127.0.0.1`    | `0.0.0.0`    |
| `NF_PORT`, or `PORT`    | `8787`         | `8787`       |
| `NF_STATE_PATH`         | `.nullfetch/…` | `/data/…`    |
| `NF_TRUSTED_PROXY_HOPS` | `0`            | `1`          |
| `NF_SETTLE_INTERVAL_MS` | `120000`       | unchanged    |
| `NF_SETTLE_THRESHOLD`   | `0`            | unchanged    |
| `NF_CHAIN_ID`           | `97`           | unchanged    |
| `NF_UPSTREAM_HEADERS`   | `{}`           | unchanged    |
| `NF_MAX_BODY_BYTES`     | `1048576`      | unchanged    |
| `NF_CHARGE_ERRORS`      | `false`        | unchanged    |
| `NF_IDENTIFY_BUYER`     | `false`        | unchanged    |
| `NF_REWRITE_LINKS`      | `true`         | unchanged    |
| `NF_DESCRIPTION`        | none           | unchanged    |
| `NF_DOCS_URL`           | none           | unchanged    |
| `NF_X402`               | `false`        | unchanged    |
| `NF_X402_MIN`           | `0`            | unchanged    |
| `NF_X402_PAY_TO`        | the settler    | unchanged    |

`NF_HOST` defaults to loopback so that running it on a laptop does not put it on the local network.
In a container that default means the host cannot reach it at all.

`NF_PORT` is read first and `PORT` second, because most hosts inject `PORT` and do not let you
rename it. Setting neither leaves the process on 8787 while the host routes somewhere else.

`NF_TRUSTED_PROXY_HOPS` is how many proxies sit in front. Almost every container host puts exactly
one load balancer there, so the caller's address is the last entry of `x-forwarded-for` rather than
the socket address. Fly.io adds its own address after the caller's, so there it is 2. Leave it at 0 behind a proxy and `/nf/whoami` reports the load balancer, which
makes the Routing Report's seller-view leg meaningless. Set it too high and a caller can forge the
address by sending the header themselves. Nothing about metering or payment depends on it; only
that one endpoint does.

**Settling is the heavy part.** Encrypting a batch takes close to twenty seconds of processor time, however
many sessions are in it. It runs in a thread of its own, so buyers are answered meanwhile. On a small shared
machine, which gets a fraction of a processor over time, raise `NF_SETTLE_INTERVAL_MS` to ten minutes. Memory
peaks at about 370 MB, so 512 MB is enough. Each settlement is also a transaction that you pay for, and
[on mainnet](mainnet.md#what-it-would-cost) once an hour would be often enough.

### What your API sees

**Only the routes you list.** Each entry in `NF_ROUTES` is a method and a path, separated by commas. A
`*` at the end of a path matches anything after it, `*` in place of the method matches any method, and
`* /*` sells everything. Matching is exact otherwise, case included, and ignores the query. There is
no default, because the gate reaches your API from inside your network and with your key: every
route it can reach, a buyer could too. A request for anything else gets a 404 with
`route_not_served`, is not forwarded and is not charged. So does a path such as `/v1/..%2fadmin`,
which is harmless as written and climbs out of `/v1` on a server that decodes it first, and any path
with an encoded control character such as `%0A` in it.

**Your own key, if it wants one.** `NF_UPSTREAM_HEADERS` is a JSON object of headers sent with every
request, such as `{"x-api-key":"..."}`. They replace whatever a buyer sent under the same names. Treat it as
a secret, and give the gate a key of its own, so that you can change it without touching anything else.
Otherwise your API gets the headers the buyer sent, less the ones described here and any whose
name has something other than letters, digits and dashes in it. If your API answers 401, the gate passes
that on, charges nobody, and prints a line telling you to check this setting.

**One customer, unless you ask for more.** Every buyer reaches your API with the same key, yours, so to
your API they are all one customer: the gate.

> If your API stores anything for whoever is calling, such as notes, files, orders or a chat history,
> one buyer can read and change what another left there. Sell only routes that give everyone the same
> answer, or turn on the setting below and have your API keep buyers apart.

With `NF_IDENTIFY_BUYER=true` the gate adds two headers to each request: `x-nf-buyer`, the address that
opened the session, and `x-nf-session`, the session's number. Both come from the session whose key
signed the request. Whatever a buyer sends under any name that starts with `x-nf-` is removed, so your
API can rely on them, as long as nothing but the gate can reach it. One buyer can hold several sessions,
one for each app. It is off by default because the API behind a gate can belong to another company, and
an address is enough to look up everything its owner has done on chain.

**No network address.** The headers that proxies and hosts use to name one are removed, whoever wrote them,
so a buyer cannot claim to be calling from `127.0.0.1`. They are recognised by name, so if your host has
one that does not end in the usual way, such as `-ip` or `-forwarded-for`, do not have your API trust it.
`x-forwarded-host` and `x-forwarded-proto` are set from `NF_PUBLIC_ORIGIN`.

### What a call costs

**A price for each route.** A call costs the listing's price, times whatever is written after its route.
With `GET /v1/*, POST /v1/search x5` a search costs five times what the rest does. The number is whole
and at least 1, so list the cheapest route's price and multiply up from it. When several entries match,
the most specific one sets the price, whatever order they are in. `/v1/Search/` and `/v1/search.json` cost
what `/v1/search` does, because many servers would run the same thing for all three. If your API answers a
dear route under some other address as well, list that one too.

You can change these numbers and restart, and they apply to sessions that are already open. A buyer is
protected by the limit they set, which nothing here can raise.

**What is not charged.** A 4xx or a 5xx, so a buyer does not pay for a mistyped request or for your
outage. Set `NF_CHARGE_ERRORS=true` if "not found" is an answer people come to you for, or if failed
requests cost you real money: nothing else stops a buyer from sending bad ones all day. A 401 is never
charged, because the key it refused was yours. An API that answers 200 and puts the error in the body,
as GraphQL does, is charged for.

**What is.** Anything else, from the moment your API starts to answer. If the connection to your API then
breaks before the end, the charge is given back, unless a settlement ran in between and carried it to the
chain, where nothing takes it back. A longer answer is more likely to meet one. If the buyer hangs up, or
takes the answer so slowly that your API gives up on them, it is not given back. A stream is one call
however long it stays open, and one that is already open is not cut off by a revoke, so end long streams
in your API.

Each answer from your API carries `x-nf-charged` with what it cost, as a multiple of the listing's price,
and `0` if it was free. A refusal by the gate itself has no such header.

### Taking x402 payments as well

An agent that already has an [x402](https://github.com/x402-foundation/x402) wallet can pay you without
opening a session, if you set `NF_X402=true`. A call with no session is then answered with x402's own
request for payment beside the usual one, and a call that comes with a payment is checked, sent to your API,
collected, and answered. Sessions go on as before.

**These payments are public.** Anyone can read who paid you, how much and when. If you want your revenue
private, leave this off.

**Each one is a transaction, and you pay the gas.** About 87,000 of it, where one settlement covers every
session's calls for a few minutes. At a low price that can cost more than the call earns, so set
`NF_X402_MIN` to the least such a call should cost, in base units: `10000` is 0.01. It applies to x402 only.

- **Where it goes.** To the settler's address, or the one in `NF_X402_PAY_TO`. The settler's key sends the
  transactions either way, so keep some tBNB on it.
- **What it is paid in.** The ordinary test USDC under cUSDC, which is `underlying` in `deployments.json`.
  The buyer signs for the exact amount through Permit2, with x402's `exact` scheme.
- **What is not charged.** The same as for a session. The payment is collected after your API has answered, so
  a call that failed is never collected.
- **What cannot be given back.** The payment for an answer that breaks off partway. It was collected before the
  first byte went out.
- **How long it adds.** Between one and two seconds when we tried it, because the answer waits for the payment
  to land.

At most eight payments are worked on at once, and more are answered with a 503. Checking one means reading
the chain, and without a limit strangers could use up your RPC allowance and stop your sessions.

### Links and redirects

An API often writes its own address into its answers: the `next` page of a list, a `Link` header, the
`Location` of something just created. The gate changes those to its own address, or a buyer who followed
one would leave the gate and be asked for a key. It does so in the three headers that carry links and in
JSON bodies, and in a body only for links to routes that are on sale. Set `NF_REWRITE_LINKS=false` to
leave bodies alone. A body that comes with a checksum or a signature is never changed.

Redirects are handed to the buyer, not followed. One that sends the same request on to a route that costs as
much or more is free, since the buyer pays when they get there. Any other is charged as the answer it is:
one that leads elsewhere, such as to a file on a storage service, one that leads to a cheaper route, and one
that answers a `POST` with a page to fetch, since your API has done the work by then. If every call fails
because your API sends http requests to https, the gate prints a line telling you to put https in
`NF_UPSTREAM_URL`.

### What does not work

- **Prices that depend on the answer**, such as per token, per row or per megabyte. A call has to have a
  price before it is made.
- **WebSockets and gRPC.** Neither is carried.
- **Calls from a web page.** The browser asks permission first with an unsigned request, which is
  refused. A server of your own, or a program, can call.
- **Free trials.** Every route on the list costs something.

### The gate's own pages

A request that carries no session is answered with where the prices are and where a buyer approves an app,
so a program that finds the gate by itself knows what to do next.

`GET /nf/info` shows anyone what is on sale and at what price, without a session. `GET /nf/healthz`,
`GET /nf/whoami` and `GET /nf/receipt/` are free as well. An API with routes of its own at those paths cannot sell
them.

`/nf/info` is also what proves the listing is yours. The web app asks it which listing it serves, and shows
buyers only listings that their own address confirms. A gate started with the right `NF_API_ID`, at the
address you registered, answers correctly by itself. If you register again, change `NF_API_ID` to the new
number: from then on the old listing counts as out of date.

### Say what your API does

A buyer decides from your page under Providers, and an agent decides from the same text. Without your words, both
see only a name, a price and a route list, and your listing is not on the main Providers list. It needs a description
and at least one example. So write a JSON file, such as `api.json`:

```json
{
  "description": "Weather for any city.",
  "limits": "60 calls a minute.",
  "examples": [
    {
      "description": "The weather in a city now.",
      "request": "GET /v1/now?city=Lagos",
      "answer": { "celsius": 31 }
    }
  ]
}
```

Set `NF_DESCRIPTION` to its path, and `NF_DOCS_URL` to your documentation if you have any. A host that takes settings
and no files can have the JSON itself in `NF_DESCRIPTION`. The gate reads it when it starts and shows it at `/nf/info`.
The web app and the agent tools pick it up from there within minutes.

- **An example is one call, as a buyer would make it.** It can have `headers` and a `body` as well. Agents send it as it
  is, so try it first. The gate adds what it costs, from your route list.
- **All of it is public.** The gate refuses a header that looks like a key. It cannot tell when an address or an answer
  holds something private.
- **The gate does not start if something is wrong with it**: an example that is not on your route list, a name it does
  not know, or a text that is too long. It says which. A text can have 500 characters, a body or an answer 4,000, and a
  file 50 examples.

Buyers also see how long your gate took to answer that page when the web app last asked, how long ago that was, and
whether the gate was taking calls. It times the gate and not the API behind it, and nobody keeps a history of it.

### Receipts and refunds

For ten minutes after an answer, the app that asked can fetch a receipt for it: which request it was, the status, the
cost, the SHA-256 of the body and what the session has cost so far, signed with the settler's key. There is nothing to
turn on. The gate remembers up to 10,000 answers, in memory, and signs only when someone asks. A restart forgets them.
A refusal by the gate has no receipt, and nor does an answer that broke off.

**You cannot deny a receipt later**, so treat the settler's key as your signature. Whoever has it can sign receipts in
your name. If you point the listing at a new settler, older receipts no longer check out against it. The total is what
your own gate has counted, and it settles by the same count, so the two agree by themselves.

If a buyer sends you one, paste it into Refunds on the seller page. It checks the signature and fills in the
session and the cost, and the money goes from your revenue to the buyer's balance, encrypted. Nothing makes you refund.
The page cannot tell whether you have paid for the same receipt before, so keep a note.

### When the gate refuses calls by itself

**It cannot see the chain.** The gate has to read the chain to know which apps have been revoked. Once the
newest block it has read is more than a minute old, it answers every paid call with a 503 and
`chain_unavailable`, forwards nothing, charges nobody and prints a line. It takes calls again by itself as
soon as it can read. The free pages keep working, and `/nf/healthz` says `"takingCalls": false` and how many
seconds behind the chain it is. The health check still answers 200 meanwhile. A host would answer a failed
one by restarting the gate, which cannot help: a gate has to read the chain to start. So watch `takingCalls`,
and use an RPC endpoint that stays up.

**A session is too new.** The gate has to decrypt a session's budget before it can serve it, and Zama's
network does that a moment after the session is opened. It takes seconds as a rule, and it has taken hours
on testnet. Until then a call from that session gets a 503 and `session_not_ready`, and is not
charged. The gate goes on asking, and other sessions are not held up.

### The state file needs a volume

The gate keeps one state file: the nonces it has seen, and the usage it has metered but not yet settled.
Every charged call goes into it before the answer goes out, so a gate that crashes or is killed goes on with
all of them when it starts again. If the whole machine goes down, the last half minute or so can be missing.

On a host with an ephemeral filesystem the file goes away on every redeploy, and what was not settled yet
goes unpaid. Mount a volume at whatever `NF_STATE_PATH` points at. The image defaults it to `/data`, and
`fly.toml` mounts a volume there. A gate that cannot write there does not start. One whose disk fills up
later goes on answering, and prints a line every few seconds until it can save again.

The file belongs to one listing on one vault, and a gate given another starts a new one, so let it settle
before you move it.

Losing the file is not a safety problem. Replays are caught either way, because the gate refuses any request
dated before the process started for as long as one could still be fresh. The count goes on from what the
vault has already charged, so what you lose is the calls since the last settlement. Nothing will tell you
that you lost them.

### Do not rate limit by address

Many unrelated callers share a few Nym exit addresses, so a per-address rate limit or block falls
on all of them at once. The gate itself keys nothing on an address. If a host puts bot protection
in front with a challenge page, routed callers will fail: Nym's exit addresses are publicly
enumerable from its network API and commercial blocklist feeds carry them. Test a paid call through
the mixnet before settling on a host.

## What has been tried

Both images were built and run on 2026-12-23 against the live vault, and CI builds them on every push. The
gate served paid calls from its container and settled them on chain. Stopped and started again, it still had
the usage it had not settled. Neither runs as root, and with no settings each stops and names the first one
it needs.

The demo seller has run on Fly.io since the same day, on the machine `fly.toml` describes. Four paid calls
from an agent on another machine took about 0.4 seconds each, and
[one settlement](https://testnet.bscscan.com/tx/0x0f0337b6702ac8416b1d182327dd5055b69dd9c70893b426be96d24d37d9ea55)
charged for exactly those four. It was asked for `/healthz` 454 times around that settlement, and the
slowest answer took 0.45 seconds.

`/nf/whoami` reports the address the proxy appended and ignores one a caller forges ahead of it.
