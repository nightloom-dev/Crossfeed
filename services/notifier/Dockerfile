# syntax=docker/dockerfile:1

# Crossfeed's notifier as an image that holds one file, `main.js`, and Node to run it.
# Build it from the repository's root:
#
#   docker build -f services/notifier/Dockerfile -t crossfeed-notifier .
#
# What stays out of the build is listed in `Dockerfile.dockerignore` beside this file:
# `.env` files first of all.

# The decision rule as WebAssembly, as `make wasm` builds it. The compiler is the one
# `rust-toolchain.toml` pins: rustup installs it on the first call.
FROM rust:slim AS rule
WORKDIR /src
COPY rust-toolchain.toml Cargo.toml Cargo.lock ./
COPY crates crates
COPY programs programs
COPY fork fork
RUN cargo build --package ballast-math-wasm --release --locked --target wasm32-unknown-unknown

# The service as one file (`vite.config.ts`), from the lockfile's dependencies.
FROM node:22-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /src
RUN corepack enable
COPY . .
COPY --from=rule /src/target/wasm32-unknown-unknown/release/ballast_math_wasm.wasm /tmp/rule.wasm
RUN node packages/math/scripts/embed-wasm.mjs /tmp/rule.wasm \
 && pnpm install --frozen-lockfile --filter "@ballast/notifier..." \
 && pnpm --filter @ballast/notifier run build

FROM node:22-alpine
WORKDIR /app
COPY --from=build /src/services/notifier/dist/main.js ./
# What the service keeps (`README.md`, "What it keeps"): mount a volume here.
RUN mkdir data && chown node:node data
VOLUME /app/data
USER node
CMD ["node", "main.js"]
