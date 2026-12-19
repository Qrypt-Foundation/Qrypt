# Local Hegotá devnet-1

A single-machine copy of Hegotá devnet-1 for running Qrypt's browser suites before the public network launches (21 to 23 Dec 2026). One reth execution node, one lighthouse consensus node with all 64 validators, Gloas and Heze (execution fork "bogota") active from the first block. Frame transactions (EIP-8141, type 0x06), the leanSPHINCS verifier at `0x81a3` and the secp256k1 verifier at `0x81a1` work from block 1.

| | |
| --- | --- |
| Execution client | `ethpandaops/reth:hegota-devnet-1`, reth v2.12.1 at `8e77317` (the `hegota-devnet-1` branch head of 18 Dec) |
| Consensus client | `ethpandaops/lighthouse:hegota-devnet-1`, Lighthouse v8.4.0-rc.2 at `7d26fd3`, beacon node and validator client |
| Orchestration | [`ethpandaops/ethereum-package`](https://github.com/ethpandaops/ethereum-package) (main, 16 Dec) on Kurtosis 1.23.0, enclave `hegota-local` |
| JSON-RPC | http://localhost:8545 (WebSocket 8546, engine 8543), CORS `*` |
| Chain ID | 70563241 (`0x434b5a9`). The genesis hash changes on every launch. |
| Slot time | 6 s (12 s on the public devnets) |
| Gas limit | 200,000,000 |

## Run

```sh
pnpm devnet:local          # up.sh: starts Docker if needed, launches the enclave, waits for blocks, refreshes the `local` record
pnpm devnet:local:smoke    # chain checks, then a self-paid and a sponsored frame transaction (see below)
pnpm devnet:local:down     # down.sh: removes the enclave and its chain data
```

A launch takes about a minute (the first one pulls about 500 MB of images). Every launch is a new chain: the contracts are gone and `networks.json` needs the new genesis hash. `up.sh` fixes the hash in the `local` record without touching `active`. To use the network:

```sh
pnpm set-network local                       # checks the RPC against the record and makes `local` active
Q=.qpay                                      # the directory with hegota-deployer.key, hegota-sponsor.key and hegota-onboard.key
npx tsx scripts/deploy-hegota.ts --deployer-key $Q/hegota-deployer.key --sponsor-key $Q/hegota-sponsor.key --onboard-key $Q/hegota-onboard.key
```

The deploy script is idempotent and every address is CREATE2 from the deployer key, so a relaunch gives the same addresses (`deployments/local.json` lists them). Run `pnpm set-network devnet-0` (or `devnet-1`) to switch back, and do not commit `active: "local"`.

Prefunded in the genesis: Qrypt's deployer (1,000,000 ETH), sponsor (100,000 ETH) and onboard (100,000 ETH) EOAs, at the addresses of the three `.qpay/hegota-*.key` files, and the Arachnid CREATE2 deployer at `0x4e59b44847b379578588920cA78FbF26c0B4956C` (devnet-0's alloc entry). Kurtosis also prefunds its own well-known test accounts.

## What makes it work

- **Docker.** There is no Docker Desktop on this Mac, only colima. Kurtosis bind-mounts the daemon socket from `DOCKER_HOST` into its own containers, and colima's host-side socket path does not exist inside the VM, so `lib.sh` forwards the VM's `/var/run/docker.sock` to `tcp://127.0.0.1:2375` over SSH and sets `DOCKER_HOST` to that. With Docker Desktop none of this runs. Run `colima stop` when you are done with the machine.
- **Kurtosis 1.23.0.** The installed 1.22.2 engine fails on the package (`PortSpec: unexpected keyword argument "host_ip"`). `lib.sh` finds or downloads 1.23.0 into `~/.local/share/kurtosis-1.23.0/` and checks its sha256.
- **EIP-8483 predeploys.** reth's `hegota-devnet-1` build marks every block invalid unless `0x8874C93c00294137fc7f76089058d1cdf40A8483` has code. `ethereum-genesis-generator:6.2.13` still writes the older addresses (`0x0000A087…`, `0x00001d22…`). `network_params.yaml` preloads the three contracts from EIP-8483 master at their CREATE2 addresses: the validator and builder registration contracts and the standalone leanXMSS verifier. The runtime code is the init code in the EIP minus its constructor prefix, and the addresses were recomputed from it. Without this the first block fails with `system contract 0x8874… has no code` and lighthouse reports `NoViablePayloadBid`.
- **Heze at epoch 0.** Gloas must be scheduled at or before Heze. The package requires `supernode: true` while Fulu is on at genesis.
- **RPC port.** `port_publisher.el` starts at 8542, which puts the JSON-RPC on 8545. The consensus REST port is random: `kurtosis port print hegota-local cl-1-lighthouse-reth http`.

## Smoke test

`smoke.ts` uses Qrypt's own codec and account v3 and no node-specific shims: it creates a throwaway leanSPHINCS key, deploys its v3 account through the CREATE2 deployer with a plain EIP-1559 transaction (`deployCalldataV3`), funds it with 1 ETH, then sends a `self` frame transaction (`buildV3`, `signHegota`, `eth_sendRawTransaction` of `encodeHegota`) and a `sponsor` one (the sponsor EOA signs `sigHash(tx)` with secp256k1, `fillSecpProof`). `--usdc ADDRESS` (the deployed MockUSDC) makes the sponsored repay frame real; `--json` writes `smoke-result.json`.

Result on reth `8e77317` (see `smoke-result.json`):

- Both shapes are admitted by the pool and included, and every frame receipt has status 1. The self-paid one is `[lean proof, self_verify, SENDER]`: 3 frames, 528,472 gas, the proof frame 23,600, VERIFY 4,441. The sponsored one is `[lean proof, secp proof, only_verify, pay, repay, SENDER]`: 6 frames, 460,888 gas, payer = the sponsor EOA, the secp proof frame 3,100, the pay frame 3,000.
- So this client's devnet-1 pool admits a default-code sponsor `pay` frame, in spite of "paymasters out" in the devnet-1 notes. Besu's pool is documented to reject it (besu#12324) and was not run here.
- The signing hash, the claim layout (`0x2828 ‖ key40 ‖ zero40`, `0x2020 ‖ pad32(addr) ‖ zero32`), the 160-bit verifier (6,854-byte input) and the intrinsic gas all agree with the codec: the node accepted proofs the codec signed, and VERIFY's `HASCLAIM` over the account's stored key passed.
- **One mismatch: the transaction hash.** reth returns `keccak256(raw tx)` from `eth_sendRawTransaction` and indexes the transaction, `eth_getTransactionByHash` and the receipt under it. The codec's `txHash` is the 32-byte signature hash (`TX_HASH_IS_SIG_HASH = true`, EIP-8141 PR #12974), and `eth_getTransactionByHash(sigHash)` returns null. That PR is on the devnet-1 blocker list but is not in this reth build. Anything that tracks a transaction by `sigHash` (the driver, `hegota-network.ts`) cannot find its receipt on this client. Use the hash the node returns, or `fullHash(tx)`, until #12974 lands in the client.
- Receipts carry `status`, `payer` and `frameReceipts[]` with `status`, `gasUsed`, `executionGasUsed`, `stateGasUsed` and `logs`. There is no `outcome` field (execution-apis #907).

## Other clients

Images with a `hegota-devnet-1` tag exist for besu, nimbus-eth1 (execution) and lighthouse, teku, lodestar, nimbus-eth2 (consensus). geth, nethermind, erigon and ethrex have only `hegota-devnet-0`; prysm and grandine have neither. To try Besu, change `el_type` and `el_image` in `network_params.yaml`; the EIP-8483 predeploys are likely needed there too.
