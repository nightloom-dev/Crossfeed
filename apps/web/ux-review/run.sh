#!/usr/bin/env bash
# The UX review's capture (ux-review/README.md): builds the decision rule's WebAssembly if it is
# missing, then the app, then pictures every screen into ux-review/shots/<name> and writes its
# INDEX.md. Usage: apps/web/ux-review/run.sh <name, e.g. round-01>
set -euo pipefail
name="${1:?usage: run.sh <name>}"
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
if [ ! -f "$root/packages/math/src/generated/wasm.ts" ]; then
  make -C "$root" wasm
fi
out="$here/shots/$name"
rm -rf "$out"
mkdir -p "$out"
cd "$here/.."
UX_SHOTS="$out" pnpm exec playwright test --config ux-review/playwright.config.ts || true
node ux-review/index.ts "$out"
# A live build for the reviewers on port 4182: the build the pictures are of.
pkill -f "vite preview --host 127.0.0.1 --port 4182" || true
nohup pnpm exec vite preview --host 127.0.0.1 --port 4182 --strictPort > "$out/preview.log" 2>&1 &
for _ in $(seq 1 30); do
  if curl -sf -o /dev/null http://127.0.0.1:4182/; then
    echo "preview: http://127.0.0.1:4182"
    exit 0
  fi
  sleep 1
done
echo "preview did not start: $out/preview.log" >&2
