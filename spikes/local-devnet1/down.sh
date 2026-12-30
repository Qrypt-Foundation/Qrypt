#!/bin/bash
# Removes the local devnet-1 enclave (all of its containers and chain data).
#   bash spikes/local-devnet1/down.sh            remove the enclave
#   bash spikes/local-devnet1/down.sh --engine   also stop the Kurtosis engine
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/lib.sh"
ensure_docker
find_kurtosis
"$KURTOSIS" enclave rm -f "$ENCLAVE"
[ "${1:-}" = --engine ] && "$KURTOSIS" engine stop
exit 0
