#!/bin/sh
# Builds the extension for production and zips extension/dist into the app's public folder, where the landing page links
# to it. Pass a path to write the zip somewhere else, for example to test packing.
# A test build (VITE_API_BASE set, see scripts/e2e-extension.ts) is never packed: the variable is cleared here.
set -e
cd "$(dirname "$0")/.."
ROOT=$(pwd)
case "${1:-}" in
  "") OUT="$ROOT/app/public/qrypt-extension.zip" ;;
  /*) OUT="$1" ;;
  *) OUT="$ROOT/$1" ;;
esac
unset VITE_API_BASE
pnpm --filter app build:extension >/dev/null
cd extension/dist
rm -f "$OUT"
zip -qr "$OUT" . -x ".*"
echo "wrote $OUT ($(wc -c < "$OUT" | tr -d ' ') bytes)"
