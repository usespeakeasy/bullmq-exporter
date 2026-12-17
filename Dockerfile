# Dependabot reads these FROM lines and can't follow ARG-interpolated tags. Keep both stages on
# the same Node release.
FROM node:24.24.0 AS builder

WORKDIR /app

COPY ["package.json", "package-lock.json", "./"]

RUN npm ci
COPY . .
RUN npm run build


FROM node:24.24.0-alpine3.25

WORKDIR /app

COPY ["package.json", "package-lock.json", "./"]

RUN npm ci --omit=dev && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

COPY --from=builder /app/dist /app
COPY ./configs /app/configs

CMD [ "node", "server.js" ]
