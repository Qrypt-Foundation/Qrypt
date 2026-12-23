# Local Hegotá devnet-1

A single-machine copy of Hegotá devnet-1 for running Qrypt's browser suites without the public network. One execution node (reth, geth or nethermind), one lighthouse consensus node with all 64 validators, Gloas and Heze (execution fork "bogota") active from the first block. Frame transactions (EIP-8141, type 0x06), the leanSPHINCS verifier at `0x81a3` and the secp256k1 verifier at `0x81a1` work from block 1.

| | |
| --- | --- |
| Execution client | `ethpandaops/reth:hegota-devnet-1` unless you pick another. See [Clients that work](#clients-that-work). |
| Consensus client | `ethpandaops/lighthouse:hegota-devnet-1`, beacon node and validator client |
| Orchestration | [`ethpandaops/ethereum-package`](https://github.com/ethpandaops/ethereum-package) (main, 16 Dec) on Kurtosis 1.23.0, enclave `hegota-local` |
| JSON-RPC | http://localhost:8545 (WebSocket 8546, engine 8543), CORS `*` |
| Chain ID | 70563241 (`0x434b5a9`). The genesis hash changes on every launch. |
| Slot time | 6 s (12 s on the public devnets) |
| Gas limit | 200,000,000 |

## Run

```sh
pnpm devnet:local          # up.sh: starts Docker if needed, launches the enclave on reth, waits for blocks, refreshes the `local` record
pnpm devnet:local geth     # the same on geth, or nethermind
pnpm check:mempool         # does the node take Qrypt's transactions? (see below)
pnpm devnet:local:down     # down.sh: removes the enclave and its chain data
```

A launch takes about a minute (the first one pulls about 500 MB of images). Every launch is a new chain: the contracts are gone and `networks.json` needs the new genesis hash. `up.sh` fixes the hash in the `local` record without touching `active`. To use the network:

```sh
pnpm build:contracts                         # the deploy script reads the compiled test tokens
pnpm set-network local                       # checks the RPC against the record and makes `local` active
pnpm deploy:hegota                           # with the keys in .qpay/ (QRYPT_QPAY names another directory)
SPONSOR_KEY="$(cat .qpay/hegota-sponsor.key)" ONBOARD_KEY="$(cat .qpay/hegota-onboard.key)" \
  pnpm --filter app exec vite --port 5180    # the site and its API, for the browser suites
```

The deploy script is idempotent and every address is CREATE2 from the deployer key, so a relaunch gives the same addresses (`deployments/local.json` lists them). Run `pnpm set-network devnet-1` to switch back. Do not commit `active: "local"`: a production build of it is refused.

Prefunded in the genesis: Qrypt's deployer (1,000,000 ETH), sponsor (100,000 ETH) and onboard (100,000 ETH) EOAs, at the addresses of the three `.qpay/hegota-*.key` files, and the Arachnid CREATE2 deployer at `0x4e59b44847b379578588920cA78FbF26c0B4956C` (devnet-0's alloc entry). Kurtosis also prefunds its own well-known test accounts.

## What makes it work

- **Docker.** There is no Docker Desktop on this Mac, only colima. Kurtosis bind-mounts the daemon socket from `DOCKER_HOST` into its own containers, and colima's host-side socket path does not exist inside the VM, so `lib.sh` forwards the VM's `/var/run/docker.sock` to `tcp://127.0.0.1:2375` over SSH and sets `DOCKER_HOST` to that. With Docker Desktop none of this runs. Run `colima stop` when you are done with the machine.
- **Kurtosis 1.23.0.** The installed 1.22.2 engine fails on the package (`PortSpec: unexpected keyword argument "host_ip"`). `lib.sh` finds or downloads 1.23.0 into `~/.local/share/kurtosis-1.23.0/` and checks its sha256.
- **EIP-8483 predeploys.** reth's `hegota-devnet-1` build marks every block invalid unless `0x8874C93c00294137fc7f76089058d1cdf40A8483` has code. `ethereum-genesis-generator:6.2.13` still writes the older addresses (`0x0000A087…`, `0x00001d22…`). `network_params.yaml` preloads the three contracts from EIP-8483 master at their CREATE2 addresses: the validator and builder registration contracts and the standalone leanXMSS verifier. The runtime code is the init code in the EIP minus its constructor prefix, and the addresses were recomputed from it. Without this the first block fails with `system contract 0x8874… has no code` and lighthouse reports `NoViablePayloadBid`.
- **Heze at epoch 0.** Gloas must be scheduled at or before Heze. The package requires `supernode: true` while Fulu is on at genesis.
- **RPC port.** `port_publisher.el` starts at 8542, which puts the JSON-RPC on 8545. The consensus REST port is random: `kurtosis port print hegota-local cl-1-lighthouse-reth http` (the last part of the name is the execution client).

## Does the mempool take Qrypt's transactions?

`pnpm check:mempool` (`smoke.ts`) uses Qrypt's own codec and account v3. It creates a throwaway leanSPHINCS key, deploys its v3 account with a plain EIP-1559 transaction, funds it with a few thousandths of an ETH, then sends a self-paid frame transaction and one that the sponsor's `pay` frame would pay for. It passes when the self-paid one is admitted, included, and every frame succeeds. The gas station's transactions start with the same frames, so the same rule admits them. `--rpc URL` points it at another node, which is how the [runbook](../../docs/runbook.md#switch-the-network) checks the public network. `--usdc ADDRESS` (the deployed `MockUSDC`) makes the repay frame of the second one real.

The `pay` shape is expected to be refused. The rules devnet-1 pins let the public mempool carry only transactions whose sender approves its own payment. That is why the gas station is Qrypt's normal path ([ADR 0005](../../docs/adr/0005-the-gas-station-takes-a-signed-transaction.md)).

## Clients that work

Run on 23 December 2026 with this setup and the signing hash of the final spec (`tests-hegota-devnet@v1.0.0`). On all three, the self-paid shape and the gas-station shape were admitted and included, and a default-code EOA could pay for itself. The sponsor's `pay` shape and a corrupted proof were refused.

| Image (tag `hegota-devnet-1`) | Digest | Version | Answer to the `pay` shape |
| --- | --- | --- | --- |
| `ethpandaops/reth` | `sha256:6fcde372e6fe6b01b83c8d0989b60f759c9987824aacb7a45959554910dfb00f` | `reth/v2.12.1-f5202ef` | `unrecognized validation prefix` |
| `ethpandaops/geth` | `sha256:8fe8f334192ffd4013bb143c1a13ede95eb644ebf2e0c83796eb8b8f0fd54594` | `Geth/v1.17.12-unstable-6ccdeda1-20261222` | `unrecognized frame validation prefix: sender must approve execution and payment together` |
| `ethpandaops/nethermind` | `sha256:7ba697ac4ccd3c29e73e4989bbbda4b2b06e1d85ee7c8debeb511856df563fdb` | `Nethermind/v2.4.0-preview+e16518a3` | `frame transaction paid by a paymaster is not accepted in the mempool` |
| `ethpandaops/lighthouse` | `sha256:f0a437631468ce4d859ea386b7472e85bc216a675afac26c0b7e9b4be3d77b33` | `v8.4.0-rc.2-7d26fd3` | |

- The tags move. `up.sh` runs whatever the tag means today, because the public network does too. To go back to a build from the table: `EL_IMAGE=ethpandaops/reth@sha256:6fcde3… pnpm devnet:local`, with the whole digest.
- Older reth builds are no evidence. `8e77317` of 18 December (`sha256:3659b096…`) still ran the previous signing hash and admitted the `pay` shape.
- Nethermind's first frame transaction after a cold start can answer `validation-prefix simulation timed out`. Send it again.
- All three name a frame transaction by its 32-byte signing hash, in the answer of `eth_sendRawTransaction` and in `eth_getTransactionByHash`.
- Receipts carry `status`, `payer` and `frameReceipts[]` with `status`, `gasUsed`, `executionGasUsed`, `stateGasUsed` and `logs`. There is no `outcome` field (execution-apis #907).
- Besu (`sha256:108f3b88…`, `v26.12-develop-147147f`) was pulled but not run. Erigon, ethrex and nimbus were not tried. `up.sh` accepts only the three clients above.
