#!/bin/sh
# Fetch the devnet-1 reference client into a cache outside the repository and patch it to EIP-8141 master plus
# EIPs #12932. Idempotent: tracked files are reset and eels.patch re-applied on every run. Override the location
# with QRYPT_HEGOTA_DEVNET1_CACHE. See README.md#devnet-1-account-v3.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
SPECS_REPO=https://github.com/spencer-tb/execution-specs.git   # head of ethereum/execution-specs PR #4209
SPECS_COMMIT=23830a1999da3dcdb1b4b64254d53e42c0aa3df4          # feat/frames-40-byte-sig-hash, 17 Dec 2026
LEAN_COMMIT=27c690a43fef4df2077002ab50bbbd0fd5c79f49           # ethereum/lean-sphincs, the pin of EIPs #12932
LEAN_PQ=0.25.0                                                 # leanVM bindings-v0.25.0, the devnet-1 crypto
CACHE=${QRYPT_HEGOTA_DEVNET1_CACHE:-$HOME/.cache/qrypt-hegota-devnet1}
SPECS=$CACHE/execution-specs
LEAN=$CACHE/lean-sphincs
mkdir -p "$CACHE"

if [ ! -d "$SPECS/.git" ]; then
  git init -q "$SPECS"
  git -C "$SPECS" remote add origin "$SPECS_REPO"
fi
if [ "$(git -C "$SPECS" rev-parse HEAD 2>/dev/null || true)" != "$SPECS_COMMIT" ]; then
  git -C "$SPECS" fetch -q --depth 1 origin "$SPECS_COMMIT"
  git -C "$SPECS" checkout -q --force --detach FETCH_HEAD
fi
test "$(git -C "$SPECS" rev-parse HEAD)" = "$SPECS_COMMIT"
git -C "$SPECS" checkout -q -- .
git -C "$SPECS" apply "$HERE/eels.patch"
(cd "$SPECS" && uv sync --frozen --python 3.12 -q && uv pip install -q --python .venv/bin/python "py-lean-pq==$LEAN_PQ")

if [ ! -d "$LEAN/.git" ]; then
  git init -q "$LEAN"
  git -C "$LEAN" remote add origin https://github.com/ethereum/lean-sphincs.git
fi
if [ "$(git -C "$LEAN" rev-parse HEAD 2>/dev/null || true)" != "$LEAN_COMMIT" ]; then
  git -C "$LEAN" fetch -q --depth 1 origin "$LEAN_COMMIT"
  git -C "$LEAN" checkout -q --force --detach FETCH_HEAD
fi
test "$(git -C "$LEAN" rev-parse HEAD)" = "$LEAN_COMMIT"
test -z "$(git -C "$LEAN" status --porcelain --untracked-files=no)"
echo "execution-specs $SPECS_COMMIT + eels.patch, py-lean-pq $LEAN_PQ, lean-sphincs $LEAN_COMMIT ready at $CACHE"
