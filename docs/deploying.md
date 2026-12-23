# Deploying

Two things get deployed: the web app, which is static, and a seller's gate, which is a long-running
Node process. The contract is already on BSC testnet and needs nothing further.

## The web app

A Vite build with no server side. `apps/web/vercel.json` carries the agent console's content
security policy, which has to be served as a header rather than declared in the page, because a
policy in a meta tag cannot carry `frame-ancestors`.

Build command `npm run build --workspace apps/web`, output `apps/web/dist`, root directory the
repository root rather than `apps/web`, because the build reads `deployments.json` at the root.

Two variables are read at build time, not at run time. Set both before the first build:

| Variable                  | What it is                                                 |
| ------------------------- | ---------------------------------------------------------- |
| `VITE_RPC_URL`            | A BSC testnet JSON-RPC endpoint the browser may call       |
| `VITE_DEMO_SELLER_ORIGIN` | The seller's bare origin, which prefills the agent console |

Leaving `VITE_DEMO_SELLER_ORIGIN` unset does not fail the build. It produces an agent console with
an empty seller field and a send button that stays disabled, which reads as a broken page rather
than a missing setting.

## A seller's gate

`apps/demo-rpc/Dockerfile` builds an image any container host can run. Build it from the repository
root, because the app is one workspace of an npm workspace tree and the install needs the root
lockfile:

```bash
docker build -f apps/demo-rpc/Dockerfile -t nullfetch-seller .
```

`apps/demo-rpc/fly.toml` is one worked example of a host. Fly is there because it gives a
persistent volume on the free tier, which the next section explains the need for. Nothing in the
image is specific to it.

### Settings

Required, and the process refuses to start without any of them:

| Variable                          | What it is                                                        |
| --------------------------------- | ----------------------------------------------------------------- |
| `NF_API_ID`                       | The registry id of the listing this process serves                |
| `NF_PUBLIC_ORIGIN`                | The bare origin buyers sign, port included, with no path          |
| `DEMO_UPSTREAM_RPC_URL`           | The upstream this proxies to                                      |
| `BNB_SMART_CHAIN_TESTNET_RPC_URL` | The endpoint the gate reads the vault through                     |
| `SETTLER_PRIVATE_KEY`             | The key that signs `settle`, funded with a little tBNB            |
| `TRANSPORT_KEY_DERIVATION_SECRET` | At least 32 random bytes, `openssl rand -hex 32`, and kept stable |

`NF_PUBLIC_ORIGIN` is the one that catches people. The gate compares it byte for byte against the
origin each request was signed over, so a path, a trailing slash or a mismatched port rejects every
request with a 401 and the logs say only that the signature did not verify.

It has to be the origin of `NF_API_ID`'s registered endpoint, because that is what buyers sign.
**Register the listing for the address you will serve on, and do it before you deploy.** A
listing's endpoint is written once by `registerApi`; `updateApi` changes the settler, the price and
the active flag, and nothing changes the endpoint, so a seller that moves needs a new listing
rather than an edit. The two demo listings on chain 97 are registered at `http://127.0.0.1:8787/rpc`
for local runs, and cannot be served from a host.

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

`NF_HOST` defaults to loopback so that running it on a laptop does not put it on the local network.
In a container that default means the host cannot reach it at all.

`NF_PORT` is read first and `PORT` second, because most hosts inject `PORT` and do not let you
rename it. Setting neither leaves the process on 8787 while the host routes somewhere else.

`NF_TRUSTED_PROXY_HOPS` is how many proxies sit in front. Almost every container host puts exactly
one load balancer there, so the caller's address is the last entry of `x-forwarded-for` rather than
the socket address. Leave it at 0 behind a proxy and `/nf/whoami` reports the load balancer, which
makes the Routing Report's seller-view leg meaningless. Set it too high and a caller can forge the
address by sending the header themselves. Nothing about metering or payment depends on it; only
that one endpoint does.

### The state file needs a volume

The gate keeps one state file: the nonces it has seen and the usage it has metered but not yet
settled. On a host with an ephemeral filesystem that file goes away on every redeploy, and the
usage in it is usage the seller is not paid for.

The process writes it on `SIGTERM` before exiting, so an ordinary redeploy loses nothing as long as
the file survives. Mount a volume at whatever `NF_STATE_PATH` points at. The image defaults it to
`/data`, and `fly.toml` mounts a volume there.

Losing the file is not a safety problem. Replays are caught either way, because the gate refuses
any request dated before the process started for as long as one could still be fresh. It is a
revenue problem, and a quiet one.

### Do not rate limit by address

Many unrelated callers share a few Nym exit addresses, so a per-address rate limit or block falls
on all of them at once. The gate itself keys nothing on an address. If a host puts bot protection
in front with a challenge page, routed callers will fail: Nym's exit addresses are publicly
enumerable from its network API and commercial blocklist feeds carry them. Test a paid call through
the mixnet before settling on a host.

## What has not been tried

The image has not been built. The container tooling in the environment this was written in has a
Docker client and no daemon, so `docker build` cannot run here.

What was checked instead, and is worth more than a build that merely succeeds: the exact install the
Dockerfile runs, `npm ci --omit=dev --ignore-scripts` against only the manifests it copies, resolves
in a clean tree. The seller then starts from that production-only dependency tree, with the
environment the image sets, and serves: `PORT` injected at 8099 is the port it listens on, `/healthz`
answers 200, `/rpc` refuses an unsigned request with a 403, `/nf/whoami` with one trusted hop
reports the address the proxy appended and ignores one a caller forges ahead of it, and the state
file is written on shutdown.
