#!/bin/bash
# Starts the local Hegotá devnet-1 (reth + lighthouse + validator client in a Kurtosis enclave) and leaves it running.
#   pnpm devnet:local            fresh network, EL JSON-RPC on http://localhost:8545
# Afterwards: `pnpm set-network local`, then deploy Qrypt's contracts (see README.md).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
. "$here/lib.sh"

ensure_docker
find_kurtosis
"$KURTOSIS" engine start >/dev/null 2>&1 || "$KURTOSIS" engine restart
"$KURTOSIS" enclave rm -f "$ENCLAVE" >/dev/null 2>&1 || true

say "Launching enclave $ENCLAVE (first run pulls about 500 MB of images)"
"$KURTOSIS" run github.com/ethpandaops/ethereum-package --enclave "$ENCLAVE" --args-file "$here/network_params.yaml" > "$here/kurtosis-run.log" 2>&1 \
  || { tail -30 "$here/kurtosis-run.log" >&2; say "kurtosis run failed, full log: $here/kurtosis-run.log"; exit 1; }

rpc() { curl -fsS -m 5 -X POST -H 'content-type: application/json' --data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":[]}" http://localhost:8545; }
say "Waiting for blocks"
for _ in $(seq 90); do
  n=$(rpc eth_blockNumber 2>/dev/null | sed -n 's/.*"result":"0x\([0-9a-f]*\)".*/\1/p' || true)
  [ -n "$n" ] && [ "$((16#$n))" -ge 2 ] && break
  sleep 2
done
[ -n "${n:-}" ] && [ "$((16#$n))" -ge 2 ] || { say "The chain did not advance. Logs: $KURTOSIS service logs $ENCLAVE el-1-reth-lighthouse"; exit 1; }

cd "$root"
npx tsx spikes/local-devnet1/refresh-record.ts
say "Local devnet-1 is up: http://localhost:8545 (block $((16#$n)))"
say "Next: pnpm set-network local && npx tsx scripts/deploy-hegota.ts --deployer-key <key file>   (spikes/local-devnet1/README.md)"
