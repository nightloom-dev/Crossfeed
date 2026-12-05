# Ballast's keeper as a container (ballast-plan.md, 5.6; apps/keeper/README.md, "Container").
# Build it from the repository's root with `make keeper-image`, or:
#
#   docker build -f apps/keeper/Dockerfile -t ballast-keeper:local .
#
# The image holds Node and one file, the bundled keeper. It runs as `node` (uid 1000), needs
# no writable file, and takes its configuration and secrets from files mounted at run time.
# It needs BuildKit, Docker's builder since Docker 23, and no `syntax` line: a frontend image
# named by tag would be one more dependency, fetched unpinned at every build.
#
# Node 22 on Debian bookworm, pinned by digest. The workspace takes a dependency only once it
# is two weeks old (pnpm-workspace.yaml), and this digest was pushed on 2026-11-05: Node
# 22.23.4. Node 22.23.5, a security release of 2026-11-11, is in the image pushed on
# 2026-11-24 (node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb):
# move to it from 2026-12-08.
ARG NODE_IMAGE=node:22.23.4-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d

FROM ${NODE_IMAGE} AS build
WORKDIR /repo
# pnpm at the version package.json pins, through corepack, without its prompt.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
# The manifests first, so the dependencies are fetched again only when they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY apps/keeper/package.json apps/keeper/
COPY packages/sdk/package.json packages/sdk/
COPY packages/math/package.json packages/math/
# Behind a proxy that inspects TLS, pass its CA as the build secret `ca`
# (docker build --secret id=ca,src=proxy-ca.crt …); it is used here and kept in no layer.
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    pnpm install --frozen-lockfile --ignore-scripts --filter "@ballast/keeper..."
COPY apps/keeper apps/keeper
COPY packages/sdk packages/sdk
COPY packages/math packages/math
# One file, dist/main.js: the keeper with everything it imports (vite.config.ts).
RUN pnpm --filter @ballast/keeper build

FROM ${NODE_IMAGE}
# The keeper needs Node alone: npm, npx, corepack and yarn go, with what they would bring.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production \
    KEEPER_CONFIG=/config/keeper.json
WORKDIR /app
# Owned by root and read-only: the keeper cannot change its own code.
COPY --from=build --chown=root:root --chmod=0444 /repo/apps/keeper/dist/main.js /app/main.js
USER node
# `/health`, `/metrics` and `/accounts/{address}`. The health check asks the port of the
# default configuration: keep `http.port` at 9464 in the container.
EXPOSE 9464
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:9464/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# `run` follows the accounts; `table` makes the lookup table once. SIGTERM stops the keeper
# after the transactions it sent land or expire, within 30 seconds.
ENTRYPOINT ["node", "/app/main.js"]
CMD ["run"]
