#!/bin/sh
# Installs the pinned build and bundling tools into a disposable directory outside the repository and prints its path.
# Usage: export LEAN_WASM_TOOLCHAIN=$(spikes/first-payment/wasm/scripts/toolchain.sh)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
dir=${1:-$(mktemp -d "${TMPDIR:-/tmp}/lean-wasm-toolchain.XXXXXX")}
cp "$here/toolchain-package.json" "$dir/package.json"
cp "$here/toolchain-lock.json" "$dir/package-lock.json"
(cd "$dir" && npm ci --no-audit --no-fund --ignore-scripts >&2)
echo "$dir"
