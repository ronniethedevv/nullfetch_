# The gate, and the demo seller built on it, as images any container host can run.
#
# Build from the REPOSITORY ROOT, not from this directory, because each is one workspace of an npm
# workspace tree and needs the root lockfile:
#
#   docker build -f apps/demo-rpc/Dockerfile --target gate -t nullfetch-gate .
#   docker build -f apps/demo-rpc/Dockerfile -t nullfetch-seller .
#
# Debian rather than Alpine: the gate pulls in Zama's SDK, which ships WebAssembly and native
# optional dependencies built against glibc. Alpine's musl is where that goes wrong quietly.
FROM node:22-slim AS deps

WORKDIR /app

# Only the manifests first, so a source change does not reinstall the tree. Every workspace's
# package.json has to be here: npm reads them all to resolve the lockfile, and a missing one fails
# the install rather than being skipped.
COPY package.json package-lock.json ./
COPY contracts/package.json ./contracts/
COPY packages/client/package.json ./packages/client/
COPY packages/gate/package.json ./packages/gate/
COPY packages/nym/package.json ./packages/nym/
COPY apps/web/package.json ./apps/web/
COPY apps/demo-rpc/package.json ./apps/demo-rpc/
COPY apps/agent-demo/package.json ./apps/agent-demo/
COPY apps/helper/package.json ./apps/helper/
COPY apps/mcp/package.json ./apps/mcp/

# --omit=dev leaves out vitest, Prettier, the web app's build tooling and the Solidity sources.
# --ignore-scripts because nothing this app needs has a useful install script, and a postinstall
# from a transitive dependency should not run as root at image build time.
RUN npm ci --omit=dev --ignore-scripts

FROM node:22-slim AS runtime

# tini reaps zombies and, more to the point here, forwards SIGTERM to node as PID 1. The seller
# persists its gate state on SIGTERM, and that write is the difference between a redeploy that
# keeps its metered usage and one that serves some calls twice.
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY deployments.json ./
COPY packages/client ./packages/client
COPY packages/gate ./packages/gate

# The state file holds metered usage that has not settled yet. On a host with no volume mounted
# here it is lost on every redeploy, and the seller is not paid for those calls. Mount something.
RUN mkdir -p /data && chown node:node /data
ENV NF_STATE_PATH=/data/gate-state.json

# 0.0.0.0, or nothing outside the container can reach it. The default is 127.0.0.1 so that a
# local run is not exposed by accident, which is the right default everywhere but here.
ENV NF_HOST=0.0.0.0
ENV NF_PORT=8787
EXPOSE 8787

# One hop: a container host puts a load balancer in front, so the socket address is the balancer's
# and the caller's is the last entry of x-forwarded-for. Wrong here means /nf/whoami reports the
# balancer, and the Routing Report's seller-view leg says nothing. Set it to match your host.
ENV NF_TRUSTED_PROXY_HOPS=1

USER node
ENTRYPOINT ["/usr/bin/tini", "--"]

# In front of an API of your own: set NF_UPSTREAM_URL and NF_ROUTES.
FROM runtime AS gate
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.NF_PORT||8787)+'/nf/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--experimental-strip-types", "packages/gate/src/cli.ts"]

# Last, so it is what a build with no --target makes.
FROM runtime AS demo
COPY apps/demo-rpc ./apps/demo-rpc
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.NF_PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--experimental-strip-types", "apps/demo-rpc/src/cli.ts"]
