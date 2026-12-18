# Keep on the same Node release as the exporter's Dockerfile.
FROM node:24.24.0-alpine3.25

WORKDIR /e2e

# pnpm as the exporter's Dockerfile installs it: the binary mise.lock pins, checked by sha256.
# docker-compose.yml passes the repository root as the `repo` context.
COPY --from=repo mise.lock ./
COPY --from=repo scripts/install-pnpm.mjs scripts/
COPY ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "./"]

# pnpm and its store go once node_modules is in place; the store is hard-linked into it.
RUN node scripts/install-pnpm.mjs /usr/local/bin \
    && pnpm install --frozen-lockfile --prod --store-dir /tmp/pnpm-store \
    && rm -rf /usr/local/bin/pnpm /tmp/pnpm-store

COPY e2e.js ./

USER node

ENTRYPOINT ["node", "e2e.js"]
