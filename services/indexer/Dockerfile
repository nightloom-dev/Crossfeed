# syntax=docker/dockerfile:1

# Crossfeed's indexer as an image that holds one file, `main.js`, and Node to run it.
# Build it from the repository's root:
#
#   docker build -f services/indexer/Dockerfile -t crossfeed-indexer .
#
# What stays out of the build is listed in `Dockerfile.dockerignore` beside this file:
# configurations and secrets first of all. The indexer runs no decision rule, so unlike the
# notifier's image this one compiles no WebAssembly.

# The service as one file (`vite.config.ts`), from the lockfile's dependencies.
FROM node:22-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@ballast/indexer..." \
 && pnpm --filter @ballast/indexer run build

FROM node:22-alpine
WORKDIR /app
COPY --from=build /src/services/indexer/dist/main.js ./
# What the indexer keeps (`README.md`, "What it keeps"): mount a volume here.
RUN mkdir data && chown node:node data
VOLUME /app/data
USER node
EXPOSE 8080
# node:sqlite still says it is experimental at every start (ADR 0017, "Storage").
CMD ["node", "--disable-warning=ExperimentalWarning", "main.js"]
