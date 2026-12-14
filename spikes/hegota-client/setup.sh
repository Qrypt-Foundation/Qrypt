#!/bin/sh
# Fetch execution-specs at the pinned commit and install it into a venv
# outside the repository. Idempotent. Override the location with QRYPT_HEGOTA_CACHE.
set -eu
COMMIT=58942c65b3f1e13b4fc513d5a0b0ab22455ae252
CACHE=${QRYPT_HEGOTA_CACHE:-$HOME/.cache/qrypt-hegota-client}
SPECS=$CACHE/execution-specs
mkdir -p "$CACHE"
if [ ! -d "$SPECS/.git" ]; then
  git init -q "$SPECS"
  git -C "$SPECS" remote add origin https://github.com/ethereum/execution-specs.git
fi
if [ "$(git -C "$SPECS" rev-parse HEAD 2>/dev/null || true)" != "$COMMIT" ]; then
  git -C "$SPECS" fetch -q --depth 1 origin "$COMMIT"
  git -C "$SPECS" checkout -q --detach FETCH_HEAD
fi
test "$(git -C "$SPECS" rev-parse HEAD)" = "$COMMIT"
test -z "$(git -C "$SPECS" status --porcelain --untracked-files=no)"
(cd "$SPECS" && uv sync --frozen --python 3.12 -q)
echo "execution-specs $COMMIT ready at $SPECS"
