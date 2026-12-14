# Hegotá devnet-0 leanSPHINCS account

Experimental, and nobody has reviewed it. This folder holds a counterfactual leanSPHINCS account for Hegotá devnet-0, plus a builder for its unsigned payments. The reference client accepts the first spend, which deploys the account and pays in one transaction, and a repeat transfer. Both were run through Ethereum execution-specs at commit `58942c65b3` with negative controls. See [spikes/hegota-client](../../../../spikes/hegota-client/README.md#account-first-spend). Nothing here has been broadcast to the live devnet.

The module is browser-safe. It imports only `viem`, [`../hegota.ts`](../hegota.ts) and [`../profiles.ts`](../profiles.ts). An esbuild `platform: "browser"` bundle builds to 52 KB with no Node built-ins. It makes no RPC calls, holds no keys, does not sign and does not broadcast.

## API

```ts
import { identity, build, maxCost } from "packages/protocol/src/hegota-account/index.ts"
import { LeanSphincs, signHegota } from "packages/lean/hegota/protocol.ts" // signer, Node or browser
import { encodeHegota } from "packages/protocol/src/hegota.ts"

const { address, runtime } = identity(pk)        // pk: 36-byte leanSPHINCS public key
// Read the chain: code = eth_getCode(address), nonce = eth_getTransactionCount(address)
const active = code === runtime                   // "0x" means not deployed yet
const tx = build({ pk, chainId, nonce, active, to, value, maxFeePerGas })
const raw = encodeHegota(signHegota(tx, signer)) // balance must be >= maxCost(tx)
```

| Export | What it does |
|---|---|
| `identity(pk) → {address, runtime}` | Returns the account address, which is CREATE2 through `0x4e59…956c` with a zero salt, and the 79-byte runtime. The address depends only on the key, not the chain. Funds can arrive before the account is deployed. |
| `build({pk, chainId, nonce, active, to, value, maxFeePerGas, priorityFeePerGas?}) → HegotaTx` | Returns an unsigned payment whose proof frame carries a placeholder signature. `signHegota` fills that signature. The frames are PROOF, then DEFAULT (only when `!active`), then VERIFY, then SENDER. `maxFee` is `maxFeePerGas × maxGas(tx)`, a total in wei rather than a per-gas price. `priorityFeePerGas` defaults to `maxFeePerGas`. The builder refuses a nonzero nonce while `!active`, a zero amount, a zero recipient, and sending to the account itself. |
| `maxGas(tx)` | Port of `validate_frame_transaction(tx).max_gas`. The spike checks it against the reference client on every case. |
| `maxCost(tx)` | `maxFee` plus the value: the balance the account must hold. |
| `runtimeCode(pk)`, `initCode(pk)` | The account bytecode. |
| `GAS` | The budget for each frame, with the measured use next to it. |
| `hegotaDevnet0`, `CREATE2_DEPLOYER`, `CREATE2_DEPLOYER_RUNTIME`, `LEANSPHINCS_VERIFIER`, `FRAME_ENTRY_POINT`, `SALT` | Pinned constants. |

### Nonces

The first spend uses nonce 0. CREATE2 sets the account's nonce to 1, and the payment approval makes it 2. The second payment uses nonce 2 with `active: true`. In general, read `eth_getTransactionCount` and `eth_getCode` before each build.

If anyone else deploys the same runtime first, which any third party can do, the account's nonce becomes 1. A pending nonce-0 first spend is then rejected with `NonceMismatchError` and is not charged. Rebuild from fresh reads with `active: true` and nonce 1. The spike covers both steps.

## Account runtime

```
CALLER != 0xaa                       -> STOP     accept plain payments from any transaction type
FRAMEPARAM(current, MODE) != VERIFY  -> STOP
HASCLAIM(0x81a3, keccak256(pk), SIG_HASH) == 0 -> REVERT
APPROVE(FRAMEPARAM(current, ALLOWED_SCOPE))
```

The key commitment is inlined as `PUSH32`, so the account has no storage. An account already running on the live devnet uses the same logic, except that it reads the key from slot 0. Its code is `0x3360aa14…5f5faa`, at `0xb81e…4c03`, for example. The live leanSPHINCS payments in the next section come from accounts like it.

The account has no recovery, no key rotation, no ERC-1271 signatures and no batching beyond what SENDER frames offer. The runtime is immutable.

## Dependencies

| Dependency | Pinned as | Live devnet-0, read-only, 15 December 2026 |
|---|---|---|
| Execution rules | execution-specs `58942c65b3`, Bogotá (EIP-8141 proof frames) | Erigon `3.10.0-dev-d9af3c5e` behind an eRPC proxy with several clients. Chain ID `705632405`, genesis `0x5007…a758`. Both match `hegotaDevnet0`. |
| CREATE2 deployer | `0x4e59b44847b379578588920ca78fbf26c0b4956c`, canonical runtime, code hash `0x2fa86add…4989` (the `deployerHash` in `profiles.ts`) | Present and canonical, with nonce `0x495`. The scan found 1,130 frames targeting it, and 9 of them were DEFAULT-mode first-spend deploys before VERIFY (see Not verified). |
| leanSPHINCS verifier | Protocol verifier `0x…81a3` with a 21,300-gas proof frame | Native, with no code at that address. A scan of blocks 1 to 3,024 found 32,346 proof frames targeting `0x81a3`, and the ones sampled used the same 21,300 budget. |
| Signer | [`packages/lean/hegota`](../../../lean/hegota/README.md): lean-sphincs `e03316d`, 36-byte public key, 5,646-byte signature | |
| Fees | | Base fee 7 wei, and `eth_maxPriorityFeePerGas` returned 2 gwei. |

## Cost

The frame calldata floor dominates the cost, because the floor charges 64 gas per encoded frame byte and the proof alone is 5.7 KB.

| | Gas used (reference client) | `maxGas` (escrow) |
|---|---|---|
| First spend to a fresh recipient | 699,894 | 883,494 |
| Repeat transfer to the same recipient | 385,312 | 568,912 |

The first spend's total includes 120,870 state gas for the code deposit and 183,600 for the new recipient. Unused budget of either kind is refunded.

## Not verified

- **Live inclusion.** Nothing was broadcast. On the live devnet, simulation does not tell valid transactions from invalid ones. `eth_call` returns `0x` for the signed first spend and also for the unsigned, altered and wrongly-active variants. `eth_estimateGas` depends on which upstream answers: one returned exactly `maxGas` (883,494) for the valid case, while another returned 207,600 for every case. Run [`spikes/hegota-client/live-probe.ts`](../../../../spikes/hegota-client/live-probe.ts) to reproduce this.
- **Mempool admission of a DEFAULT frame before VERIFY.** The pinned spec has no mempool policy. The live chain has nonetheless included this shape at least 9 times, in blocks 715 to 1,816. Each of those transactions had nonce 0, a `0x81a3` proof, a DEFAULT frame to `0x4e59` with a zero salt, then VERIFY, and every frame succeeded. Examples are `0x9a91b734…8ed0` and `0xf210cb88…89e8`. Those accounts also carried a secp256k1 proof and used a separate payer frame, so Qrypt's exact frame list has not been admitted live.
- The fee semantics of this revision: `maxFee` is a total in wei, and the tip is paid on top of the base fee, up to that total.

All keys in the spike are public test fixtures. **Never fund `0xF53b…3Ab7` or any other test address.**
