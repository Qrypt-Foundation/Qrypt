#!/bin/bash
# Starts a local network with devnet-2's tree hashes (one execution client and nimbus in a Kurtosis enclave) and leaves it running.
#   bash spikes/local-devnet2/up.sh [nethermind|geth|erigon|ethrex]
# Then: pnpm check:mempool --rules 8141-tree-hash-b02c5f5f --deploy-usdc     and at the end: ENCLAVE=hegota-treehash bash spikes/local-devnet1/down.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
ENCLAVE=hegota-treehash
. "$here/../local-devnet1/lib.sh"

el="${1:-nethermind}"
extra=""
case "$el" in
  nethermind) image="nethermindeth/nethermind:hegota-devnet-1-treehash-13f3c72@sha256:fc7345c690438caf272274049b8a6571b3e45a3a57514cb665ef2b3c0567a8ca" ;;
  geth) image="ghcr.io/vanshsahay/geth:hegota-devnet-1-treehash-7f4d734" ;;
  ethrex) image="ghcr.io/lambdaclass/ethrex:hegota-devnet-1-treehash" ;;
  erigon) image="ethpandaops/erigon:hegota-devnet-1@sha256:842e4bc57c45768fa978db780027c9e175710bde1218fb74f13e4987636de880"; extra="el_extra_params: [--experimental.8141.treehash]" ;;
  *) say "Unknown execution client '$el': use nethermind, geth, erigon or ethrex"; exit 1 ;;
esac
image="${EL_IMAGE:-$image}"
params=$(mktemp)
trap 'rm -f "$params"' EXIT
sed -e "s|EL_TYPE|$el|" -e "s|EL_IMAGE|$image|" -e "s|EL_EXTRA|$extra|" "$here/network_params.yaml" > "$params"

ensure_docker
find_kurtosis
"$KURTOSIS" engine start >/dev/null 2>&1 || "$KURTOSIS" engine restart
"$KURTOSIS" enclave rm -f "$ENCLAVE" >/dev/null 2>&1 || true
say "Launching enclave $ENCLAVE on $image"
"$KURTOSIS" run github.com/ethpandaops/ethereum-package --enclave "$ENCLAVE" --args-file "$params" > "$here/kurtosis-run.log" 2>&1 \
  || { tail -30 "$here/kurtosis-run.log" >&2; say "kurtosis run failed, full log: $here/kurtosis-run.log"; exit 1; }
say "Up on http://localhost:8545. Frame transactions start at epoch 2, about three minutes after this."
