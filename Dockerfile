ARG NODE_VERSION="24.24.0"
ARG ALPINE_VERSION="3.25"

FROM node:$NODE_VERSION AS builder

WORKDIR /app

COPY ["package.json", "package-lock.json*", "./"]

RUN npm install
COPY . .
RUN npm run build


FROM node:$NODE_VERSION-alpine$ALPINE_VERSION

WORKDIR /app

COPY ["package.json", "package-lock.json*", "./"]

RUN npm install --omit=dev && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

COPY --from=builder /app/dist /app
COPY ./configs /app/configs

CMD [ "node", "server.js" ]
