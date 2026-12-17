# Dependabot reads these FROM lines and can't follow ARG-interpolated tags. Keep every stage on
# the same Node release.
FROM node:24.24.0 AS builder

WORKDIR /app

COPY ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "./"]

# The pnpm that package.json's packageManager names. A global install ignores .npmrc, so the
# cooldown is passed here.
RUN npm install -g --min-release-age=7 "$(node -p 'require("./package.json").packageManager.split("+")[0]')" \
    && pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build


# Production dependencies, installed on the runtime's Alpine so platform packages match it.
FROM node:24.24.0-alpine3.25 AS deps

WORKDIR /app

COPY ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "./"]

RUN npm install -g --min-release-age=7 "$(node -p 'require("./package.json").packageManager.split("+")[0]')" \
    && pnpm install --frozen-lockfile --prod


FROM node:24.24.0-alpine3.25

WORKDIR /app

RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

COPY package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=builder /app/dist /app
COPY ./configs /app/configs

CMD [ "node", "server.js" ]
