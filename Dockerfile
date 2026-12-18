# Dependabot reads these FROM lines and can't follow ARG-interpolated tags. Keep every stage on
# mise.toml's Node release; test/pins.test.ts fails when they differ.
FROM node:24.24.0 AS builder

WORKDIR /app

COPY ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "mise.lock", "./"]
COPY scripts/install-pnpm.mjs scripts/

RUN node scripts/install-pnpm.mjs /usr/local/bin && pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build


# Production dependencies, installed on the runtime's Alpine so platform packages match it.
FROM node:24.24.0-alpine3.25 AS deps

WORKDIR /app

COPY ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "mise.lock", "./"]
COPY scripts/install-pnpm.mjs scripts/

RUN node scripts/install-pnpm.mjs /usr/local/bin && pnpm install --frozen-lockfile --prod


FROM node:24.24.0-alpine3.25

WORKDIR /app

RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

COPY package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=builder /app/dist /app
COPY ./configs /app/configs

CMD [ "node", "server.js" ]
