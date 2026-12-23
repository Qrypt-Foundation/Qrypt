#!/bin/sh
# Fetch the devnet-1 reference client into a cache outside the repository: the execution-specs release the launch clients
# are tested against, unmodified. Idempotent. Override the location with QRYPT_HEGOTA_DEVNET1_CACHE. See ../README.md.
set -eu
SPECS_TAG=tests-hegota-devnet@v1.0.0
SPECS_COMMIT=370d8cba2b165287e5c99c9828ece9e869358d5a
LEAN_COMMIT=27c690a43fef4df2077002ab50bbbd0fd5c79f49           # ethereum/lean-sphincs, the pin of EIP-8141
LEAN_PQ=0.25.0                                                 # leanVM bindings-v0.25.0, the devnet-1 crypto
CACHE=${QRYPT_HEGOTA_DEVNET1_CACHE:-$HOME/.cache/qrypt-hegota-devnet1}
mkdir -p "$CACHE"

checkout() { # directory, repository, commit
  if [ ! -d "$1/.git" ]; then git init -q "$1"; fi
  if [ "$(git -C "$1" rev-parse HEAD 2>/dev/null || true)" != "$3" ]; then
    git -C "$1" fetch -q --depth 1 "https://github.com/ethereum/$2.git" "$3"
    git -C "$1" checkout -q --force --detach FETCH_HEAD
  fi
  git -C "$1" checkout -q -- .
  test "$(git -C "$1" rev-parse HEAD)" = "$3"
  test -z "$(git -C "$1" status --porcelain)"
}
checkout "$CACHE/execution-specs" execution-specs "$SPECS_COMMIT"
checkout "$CACHE/lean-sphincs" lean-sphincs "$LEAN_COMMIT"
(cd "$CACHE/execution-specs" && uv sync --frozen --python 3.12 -q)
"$CACHE/execution-specs/.venv/bin/python" -I -c "from importlib.metadata import version; assert version('py-lean-pq') == '$LEAN_PQ', version('py-lean-pq')"
echo "execution-specs $SPECS_TAG ($SPECS_COMMIT), py-lean-pq $LEAN_PQ, lean-sphincs $LEAN_COMMIT ready at $CACHE"
