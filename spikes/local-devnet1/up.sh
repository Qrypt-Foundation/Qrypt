#!/bin/bash
# Starts the local Hegotá devnet-1 (an execution client + lighthouse + validator client in a Kurtosis enclave) and leaves it running.
#   pnpm devnet:local                  fresh network on reth, EL JSON-RPC on http://localhost:8545
#   pnpm devnet:local geth             the same on geth, or nethermind
#   EL_IMAGE=ethpandaops/reth@sha256:... pnpm devnet:local     one exact build (README.md lists the ones that work)
# Afterwards: `pnpm set-network local`, then deploy Qrypt's contracts (see README.md).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
. "$here/lib.sh"

el="${1:-reth}"
case "$el" in reth|geth|nethermind) ;; *) say "Unknown execution client '$el': use reth, geth or nethermind"; exit 1 ;; esac
image="${EL_IMAGE:-ethpandaops/$el:hegota-devnet-1}"
params=$(mktemp)
trap 'rm -f "$params"' EXIT
sed -e "s|el_type: .*|el_type: $el|" -e "s|el_image: .*|el_image: $image|" "$here/network_params.yaml" > "$params"

ensure_docker
find_kurtosis
"$KURTOSIS" engine start >/dev/null 2>&1 || "$KURTOSIS" engine restart
"$KURTOSIS" enclave rm -f "$ENCLAVE" >/dev/null 2>&1 || true

# The tag moves with the spec, and Docker reuses a cached copy without asking: that would test last week's rules.
say "Pulling $image"
docker pull -q "$image" >&2

say "Launching enclave $ENCLAVE on $image (first run pulls about 500 MB of images)"
"$KURTOSIS" run github.com/ethpandaops/ethereum-package --enclave "$ENCLAVE" --args-file "$params" > "$here/kurtosis-run.log" 2>&1 \
  || { tail -30 "$here/kurtosis-run.log" >&2; say "kurtosis run failed, full log: $here/kurtosis-run.log"; exit 1; }

rpc() { curl -fsS -m 5 -X POST -H 'content-type: application/json' --data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":[]}" http://localhost:8545; }
say "Waiting for blocks"
for _ in $(seq 90); do
  n=$(rpc eth_blockNumber 2>/dev/null | sed -n 's/.*"result":"0x\([0-9a-f]*\)".*/\1/p' || true)
  [ -n "$n" ] && [ "$((16#$n))" -ge 2 ] && break
  sleep 2
done
[ -n "${n:-}" ] && [ "$((16#$n))" -ge 2 ] || { say "The chain did not advance. Logs: $KURTOSIS service logs $ENCLAVE el-1-$el-lighthouse"; exit 1; }

cd "$root"
npx tsx spikes/local-devnet1/refresh-record.ts
say "Local devnet-1 is up: http://localhost:8545 (block $((16#$n)))"
say "Next: pnpm build:contracts && pnpm set-network local && pnpm deploy:hegota   (spikes/local-devnet1/README.md)"
