# Keep on the same Node release as the exporter's Dockerfile.
FROM node:24.24.0-alpine3.25

WORKDIR /e2e

COPY ["package.json", "package-lock.json", "./"]

RUN npm ci --omit=dev

COPY e2e.js ./

USER node

ENTRYPOINT ["node", "e2e.js"]
