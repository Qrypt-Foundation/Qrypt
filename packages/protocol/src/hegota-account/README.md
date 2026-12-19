# Hegotá devnet-0 leanSPHINCS account

Experimental, and nobody has reviewed it. This folder holds the counterfactual leanSPHINCS accounts that Qrypt uses on Hegotá devnet-0, their transaction builders, the gas sponsor's policy and the signature check behind Qrypt's own APIs. The reference client accepts every shape below at Ethereum execution-specs commit `58942c65b3`, with negative controls. See [spikes/hegota-client](../../../../spikes/hegota-client/README.md#account-first-spend). Both account versions have also paid on the live devnet.

| File | Holds |
| --- | --- |
| [`index.ts`](index.ts) | Account v1: 79-byte runtime, immutable key, self-paid ETH only |
| [`v2.ts`](v2.ts) | [Account v2](#account-v2): key rotation, ERC-1271 approved hashes, gas sponsors and batches |
| [`v3.ts`](v3.ts) | [Account v3](#account-v3-devnet-1): the devnet-1 runtime, with the raw 40-byte key in storage, rotation and ERC-1271 approved hashes |
| [`sponsor.ts`](sponsor.ts) | [Sponsorship](#sponsorship): the shared build and check for gas repaid in test USDC |
| [`server.ts`](server.ts) | [Authorization](#authorization-for-qrypts-apis): off-chain checks for the sponsor, recovery and push APIs |

The wallet creates v2 accounts. v1 is the legacy account from the first Hegotá release, and `scripts/hegota-canary.ts` still uses it. When a key's v1 address holds ETH, the wallet offers one transaction that moves it to the key's v2 address. This README first describes v1.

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

- **Simulation.** v1 payments were included live in blocks 3124 and 3129 (see [the transition guide](../../../../docs/research/hegota-transition.md)), but simulation on the live devnet does not tell valid transactions from invalid ones. `eth_call` returns `0x` for the signed first spend and also for the unsigned, altered and wrongly-active variants. `eth_estimateGas` depends on which upstream answers: one returned exactly `maxGas` (883,494) for the valid case, while another returned 207,600 for every case. Run [`spikes/hegota-client/live-probe.ts`](../../../../spikes/hegota-client/live-probe.ts) to reproduce this.
- **Mempool admission of a DEFAULT frame before VERIFY.** The pinned spec has no mempool policy. The live chain has nonetheless included this shape at least 9 times, in blocks 715 to 1,816. Each of those transactions had nonce 0, a `0x81a3` proof, a DEFAULT frame to `0x4e59` with a zero salt, then VERIFY, and every frame succeeded. Examples are `0x9a91b734…8ed0` and `0xf210cb88…89e8`. Those accounts also carried a secp256k1 proof and used a separate payer frame. Qrypt's own v1 first spend, with this exact frame list, was then included in block 3124.
- The fee semantics of this revision: `maxFee` is a total in wei, and the tip is paid on top of the base fee, up to that total.

All keys in the spike are public test fixtures. **Never fund `0xF53b…3Ab7` or any other test address.**

## Account v2

Experimental, and nobody has reviewed it. [`v2.ts`](v2.ts) holds the account and its builder, and [`server.ts`](server.ts) holds an off-chain signature check. v1 stays as it is. The reference client accepts all 19 v2 cases, valid and invalid, in [`account-v2-report.json`](../../../../spikes/hegota-client/evidence/account-v2-report.json). See [spikes/hegota-client](../../../../spikes/hegota-client/README.md#account-v2). Every wallet shape has also landed on the live devnet, in blocks 3339 to 3348. See [Live gas](#live-gas).

v2 keeps its signer in storage, so the key can change while the address stays the same:

| Storage | Holds |
|---|---|
| slot 0 | `verifier`: the address of the verifier, such as `0x…81a3` for leanSPHINCS or `0x…81a1` for secp256k1 |
| slot 1 | `keyHash`: the claim key. For leanSPHINCS this is `keccak256(pk)` of the 36-byte public key. For secp256k1 it is the address, left-padded. |
| `keccak256(h ‖ 2)` | `approved[h]`, 1 once `approveHash(h)` has run (a Solidity mapping at slot 2) |

The address is a CREATE2 address through `0x4e59…956c` with a zero salt. The initcode is the 29-byte constructor, then the 280-byte runtime, then `verifier` and `keyHash` as 32-byte words. Those two words are the initial signer, so the address commits to the initial key and survives every rotation.

### API

```ts
import { identityV2, buildV2, paymentCall, erc20TransferCall, rotationCalls, approveHashCall,
  fillSponsorProof, sponsorDigest, maxCostV2 } from "packages/protocol/src/hegota-account/v2.ts"
import { serverVerifySignature } from "packages/protocol/src/hegota-account/server.ts"

const { address } = identityV2(pk)                                     // fixed by the initial key
let tx = buildV2({ pk, chainId, nonce, active, calls: [paymentCall(to, value)], maxFeePerGas })
tx = signHegota(tx, signer)                                            // once per leanSPHINCS key in the tx
// sponsored: buildV2({ ..., sponsor, calls: [erc20TransferCall(token, sponsor, fee)] }), then
tx = fillSponsorProof(tx, await sponsorAccount.sign({ hash: sponsorDigest(tx) }))
// rotation: buildV2({ ..., ...rotationCalls(newPk) }), then signHegota with the old key and with the new key
// after a rotation: buildV2({ pk: newPk, account: address, ... })
```

| Export | What it does |
|---|---|
| `identityV2(pk)`, `identityFor(verifier, keyHash)` → `{address, initcode, runtime}` | The counterfactual account. `identityV2` uses `0x…81a3` and `keccak256(pk)`. |
| `buildV2(params)` → `HegotaTx` | Returns an unsigned transaction. Its frames, in order: the lean PROOF (placeholder), one lean PROOF per `extraProofs` key, the sponsor's secp256k1 PROOF placeholder when `sponsor` is set, a DEFAULT deploy frame when `!active`, the account's VERIFY (flags 3, or flags 2 when sponsored), the sponsor's VERIFY (flags 1, empty data), then one SENDER frame per call. With `atomic`, every SENDER frame except the last carries ATOMIC_BATCH. A call `to: null`, or to the account, targets the account itself. `maxFee` is `maxFeePerGas × maxGas(tx)`. The builder refuses: no calls; a nonzero nonce, or a key other than the initial key, while `!active`; the account as its own sponsor; and a PROOF + VERIFY budget at or above `MEMPOOL_PREFIX_CAP`. |
| `BuildV2Params` | `{pk, account?, chainId, nonce, active, calls: CallV2[], atomic?, sponsor?, maxFeePerGas, priorityFeePerGas?, extraProofs?: Hex[]}` |
| `CallV2` | `{to: Address \| null, value, data, execution, state}` |
| `paymentCall(to, value)`, `erc20TransferCall(token, to, amount)` | Calls with the measured budgets |
| `rotationCalls(newPk)` → `{calls, extraProofs}` | `rotate(0x81a3, keccak256(newPk))` on the account itself, plus the new key as an extra proof. Spread both into `buildV2`. |
| `approveHashCall(hash)` | `approveHash(hash)` on the account itself |
| `sponsorDigest(tx)`, `fillSponsorProof(tx, sig65)`, `fillSecp256k1Proof(tx, signer, sig65)`, `secp256k1ProofFrame(signer, proof?)`, `sponsorOf(tx)` | Fill a secp256k1 proof from a 65-byte `r ‖ s ‖ v` signature of the raw signing hash. `v` may be 0, 1, 27 or 28, and `s` must be low. The signing hash commits only to proof lengths, so lean signing and sponsor signing can happen in either order. |
| `maxCostV2(tx)` → `{account, sponsor}` | The balance each party must hold. The account always pays the values, and the fee escrow `maxFee` unless a sponsor pays it. |
| `validationPrefix(tx)` → `{proofAndVerify, throughLastVerify}`, `MEMPOOL_PREFIX_CAP` | The declared execution budgets that the live mempool caps at 100,000, plus the same sum including the deploy frame |
| `serverVerifySignature({account, pk, digest, signature, keyHashOnChain})` | An off-chain check for Qrypt's APIs, described below. Malformed input returns false. |
| `RUNTIME_V2`, `RUNTIME_V2_SOURCE`, `INIT_PREFIX_V2`, `initCodeV2`, `SELECTOR`, `EVENT`, `ERC1271_MAGIC`, `approvedSlot(h)`, `SECP256K1_VERIFIER`, `GAS_V2` | Code, ABI and constants |

The nonces work as in v1: 0 for the first spend, then 2.

`serverVerifySignature` returns true only when `pk` is the account's current key and `signature` is that key's leanSPHINCS signature of `digest` (`signDigest(signer, digest)`). Pass `keyHashOnChain` as `signer()[1]` read from the deployed account. The key must hash to it, and the caller should also check that `signer()[0]` is `0x…81a3`. Pass null when the account has no code yet, and the address must then equal `identityV2(pk).address`. The signature is checked with `leansphincsVerifier(keyHash ‖ digest ‖ pk ‖ signature)`, the port of the protocol verifier. `server.ts` imports the verifier from `packages/lean/hegota`, so it is a separate module from `v2.ts`. Both bundle for the browser with no Node built-ins: `v2.ts` builds to 92 KB and `server.ts` to 69 KB.

### Runtime

The runtime is 280 bytes, and its `keccak256` is `0xf317…3902`. It is hand-assembled from `RUNTIME_V2_SOURCE` by a small two-pass assembler in `v2.ts`, and the spike pins its hash. The frame-only opcodes (APPROVE `0xaa`, TXPARAM `0xb0`, FRAMEPARAM `0xb3`, HASCLAIM `0xb4`) halt in any other transaction type. They therefore appear only on the paths that a frame transaction reaches: calls from the entry point and the account's own SENDER frames. Plain ETH and the two views run anywhere, including `eth_call`.

```
00: CALLER PUSH1 0xaa EQ PUSH1 0x45 JUMPI                 entry point (VERIFY/DEFAULT frame) -> 45
07: CALLDATASIZE ISZERO PUSH1 0x43 JUMPI                  no calldata -> STOP: ETH in from anyone
0c: PUSH0 CALLDATALOAD PUSH1 0xe0 SHR                     selector
    DUP1 PUSH4 0x1626ba7e EQ PUSH1 0x69 JUMPI             isValidSignature(bytes32,bytes) -> 69, anyone
1b: DUP1 PUSH4 0x238ac933 EQ PUSH1 0x94 JUMPI             signer() -> 94, anyone
25: ADDRESS CALLER EQ ISZERO PUSH1 0x3f JUMPI             caller is not the account itself -> REVERT
2c: DUP1 PUSH4 0xf7cd1ef2 EQ PUSH1 0xa3 JUMPI             rotate(address,bytes32) -> a3
36: PUSH4 0xd4d9bdcd EQ PUSH1 0xe0 JUMPI                  approveHash(bytes32) -> e0
3f: JUMPDEST PUSH0 PUSH0 REVERT                           anything else
43: JUMPDEST STOP
45: JUMPDEST PUSH1 0x02 PUSH1 0x0a TXPARAM FRAMEPARAM      FRAMEPARAM(current frame, MODE)
    PUSH1 0x01 EQ ISZERO PUSH1 0x43 JUMPI                 not VERIFY -> STOP
53: PUSH1 0x08 TXPARAM PUSH1 0x01 SLOAD PUSH0 SLOAD       SIG_HASH, keyHash, verifier
    HASCLAIM ISZERO PUSH1 0x3f JUMPI                      no claim by the current signer over SIG_HASH -> REVERT
60: PUSH1 0x06 PUSH1 0x0a TXPARAM FRAMEPARAM PUSH0 PUSH0 APPROVE   approve the frame's allowed scope
69: JUMPDEST PUSH1 0x04 CALLDATALOAD PUSH0 MSTORE PUSH1 0x02 PUSH1 0x20 MSTORE
    PUSH1 0x40 PUSH0 KECCAK256 SLOAD PUSH1 0x84 JUMPI     approved[hash] -> 84
7c: PUSH4 0xffffffff PUSH1 0x8a JUMP
84: JUMPDEST PUSH4 0x1626ba7e
8a: JUMPDEST PUSH1 0xe0 SHL PUSH0 MSTORE PUSH1 0x20 PUSH0 RETURN   bytes4, left-aligned
94: JUMPDEST PUSH0 SLOAD PUSH0 MSTORE PUSH1 0x01 SLOAD PUSH1 0x20 MSTORE PUSH1 0x40 PUSH0 RETURN   (verifier, keyHash)
a3: JUMPDEST PUSH1 0x24 CALLDATALOAD PUSH1 0x04 CALLDATALOAD     verifier', keyHash'
    PUSH1 0x08 TXPARAM DUP3 DUP3 HASCLAIM ISZERO PUSH1 0x3f JUMPI    no claim by the NEW signer over SIG_HASH -> REVERT
b4: DUP1 PUSH0 SSTORE DUP2 PUSH1 0x01 SSTORE              store both
    PUSH32 SignerRotated PUSH0 PUSH0 LOG3 STOP           SignerRotated(address indexed verifier, bytes32 indexed keyHash)
e0: JUMPDEST PUSH1 0x04 CALLDATALOAD DUP1 PUSH0 MSTORE PUSH1 0x02 PUSH1 0x20 MSTORE
    PUSH1 0x01 PUSH1 0x40 PUSH0 KECCAK256 SSTORE         approved[hash] = 1
    PUSH32 HashApproved PUSH0 PUSH0 LOG2 STOP            HashApproved(bytes32 indexed hash)
```

The constructor (`INIT_PREFIX_V2`, 29 bytes) copies the two argument words into memory and stores them in slots 0 and 1. It then returns the runtime: `PUSH1 0x40 PUSH2 0x0135 PUSH0 CODECOPY PUSH0 MLOAD PUSH0 SSTORE PUSH1 0x20 MLOAD PUSH1 0x01 SSTORE PUSH2 0x0118 PUSH1 0x1d PUSH0 CODECOPY PUSH2 0x0118 PUSH0 RETURN`.

How each path is authorized:

- **VERIFY.** The account accepts any claim that the transaction proves for `(sload 0, sload 1, signing hash)`. The verifier can be any verifier. A VERIFY frame in another sender's transaction can target the account, and the account then approves payment for that transaction, but only when that transaction carries this account's proof over its own signing hash. That makes a v2 account usable as a sponsor. A DEFAULT frame that calls the account just stops.
- **`rotate`.** Only the account can call it, through its own SENDER frame, which can run only after VERIFY approved execution under the current key. It also requires a claim by the new signer over the same signing hash, as proof that the new key is held. The verifier word is compared whole, so a dirty address never matches, and a zero key can never be claimed. Rotating to `0x…81a1` with a left-padded address hands control to a secp256k1 key, and the spike runs that case.
- **`approveHash`.** Only the account can call it. The approval is permanent: there is no revoke, and a rotation does not clear it. `isValidSignature` ignores its signature argument, as Safe does for approved hashes. An approval applies only to the account that made it, so it cannot be replayed to another account.

### Gas

All figures below are from the reference client. The calldata floor dominates (64 gas per encoded frame byte, and a lean proof is 5.7 KB), so for most shapes `maxGas` equals the gas used. Execution budgets then cost nothing extra, and unused budget is refunded. The prefix is the declared execution budgets: PROOF + VERIFY, then the same sum with the deploy frame included.

| Shape | Gas used | `maxGas` | Prefix: PROOF+VERIFY / incl. deploy | Measured per frame: execution / budget, state |
|---|---|---|---|---|
| First spend, self-paid, ETH to a fresh address | 1,221,504 | 1,405,104 | 27,300 / 73,300 | proof 21,300; deploy 39,606/46,000, state 624,240/807,840; VERIFY 397/6,000; send 3,000/30,000, 183,600 |
| First spend, sponsored, ERC-20 repays the sponsor | 1,335,808 | 1,335,808 | 35,400 / 81,400 | lean 21,300; secp 3,100; deploy 39,606, state 807,840 (includes NEW_ACCOUNT); VERIFY 397; sponsor VERIFY 3,000/5,000; transfer 29,912/45,000, 97,920 |
| Repeat payment | 385,312 | 568,912 | 27,300 / 27,300 | VERIFY 4,397/6,000 (cold slots); send 3,000 |
| ERC-20 transfer (MockUSDC, fresh holder) | 487,264 | 487,264 | 27,300 / 27,300 | transfer 29,912/45,000, 97,920 |
| Rotation (new lean key) | 757,856 | 757,856 | 48,600 / 48,600 | two lean proofs; `rotate` 12,000/30,000 |
| Rotation to secp256k1 (verifier changes too) | 398,240 | 398,240 | 30,400 / 30,400 | `rotate` 22,000/30,000 |
| approveHash | 483,808 | 483,808 | 27,300 / 27,300 | `approveHash` 13,570/20,000, 97,920 |

Every prefix is under 100,000. Combining shapes adds up: a sponsored first spend that also rotates totals 56,700 for PROOF + VERIFY, but 102,700 once the deploy frame is counted. That fails the stricter count, so rotate after the first spend. `buildV2` enforces only the measured PROOF + VERIFY rule. The 280-byte code deposit costs 428,400 state gas, and 66 bytes of that are the two event topics. Each of the two fresh storage slots costs 97,920 state gas plus 12,100 execution gas.

### Live gas

[`spikes/hegota-live/p6-v2-shapes.ts`](../../../../spikes/hegota-live/p6-v2-shapes.ts) sent every wallet shape from one fresh account that held only test USDC, with a 0.05 gwei tip. The results are in [`p6-v2-shapes.json`](../../../../spikes/hegota-live/p6-v2-shapes.json). The sponsor paid every transaction except the type-2 deposit and the last one.

| Block | Shape | Status | Gas used | PROOF + VERIFY | Repay (test USDC) |
| ---: | --- | --- | ---: | ---: | ---: |
| 3339 | Sponsored first spend: deploy, USDC payment, repay | success | 1,440,384 | 35,400 | 0.216058 |
| 3341 | `approveHash` | success | 502,816 | 35,400 | 0.090111 |
| 3342 | Atomic swap, 5 USDC to tEUR | success | 687,456 | 35,400 | 0.310307 |
| 3343 | Same swap with an impossible minimum | swap frame failed, repay kept | 491,616 | 35,400 | 0.310310 |
| 3345 | Rotation to a new lean key | success | 776,864 | 56,700 | 0.131218 |
| 3346 | Payment signed by the new key | success | 408,352 | 35,400 | 0.090629 |
| 3347 | ETH in, from a type-2 transaction | success | 21,040 | | |
| 3348 | Self-paid ETH payment | success | 568,912 | 27,300 | 0 |

In block 3343 the last frame failed, which rolled back the approvals in the batch. The repay frame sits outside the batch, so it still paid the sponsor.

### Not verified (v2)

- **The deploy frame and the cap.** The mempool caps PROOF + VERIFY at 100,000 ([`p5-prefix-cap.ts`](../../../../spikes/hegota-live/p5-prefix-cap.ts)). Every live shape also stays under 100,000 when the deploy frame is counted, so it is still unknown whether the cap counts that frame.
- **Tokens other than MockUSDC.** The `erc20Transfer` budget has 50% headroom over MockUSDC. A real token can cost more, so pass an explicit `execution`.
- **Mempool rules for storage reads in VERIFY.** The account reads only its own slots 0 and 1.

## Sponsorship

[`sponsor.ts`](sponsor.ts) is the one module that both the wallet and `app/api/sponsor.ts` import, so the repay amount and the frame layout cannot drift between them.

A sponsored transaction has two VERIFY frames. The account's VERIFY approves execution only (flags 2). The sponsor is an EOA. It signs the signing hash with secp256k1, the transaction carries that signature in a PROOF frame to the protocol verifier `0x…81a1`, and the sponsor's own VERIFY frame approves payment (flags 1). The account's first SENDER frame then repays the sponsor in test USDC. The repay sits outside any atomic batch, so a failed swap still repays.

| Export | What it does |
| --- | --- |
| `repayUsdc(maxFee, usdcPerEth)` | The repay: the whole `maxFee` at the fixed rate, rounded up. Unused gas is not refunded in USDC. |
| `buildSponsored(params, terms)` → `{tx, repay}` | `buildV2` with the sponsor set and `transfer(sponsor, repay)` as the first call. The repay's own calldata raises `maxFee`, so it repeats until the repay covers the fee it produces. |
| `checkSponsored(tx, terms & {chainId, maxFeeWei, maxTipWei})` → `{account, repay}` | Pure policy. Throws a message fit for an API response. |
| `SponsorTerms` | `{sponsor, usdc, usdcPerEth}`. The deployment sets `usdcPerEth` to 3,000 USDC per ETH. |

`checkSponsored` refuses a transaction when any of these hold:

- the chain ID is wrong, or the transaction names another sponsor, or the sponsor is the sender,
- `maxFee` or the tip is over the caller's cap,
- PROOF + VERIFY is at or over `MEMPOOL_PREFIX_CAP`,
- the sponsor's secp256k1 PROOF frame is missing,
- there are not exactly two VERIFY frames, or the account's VERIFY does not approve execution only,
- any frame other than the sponsor's VERIFY calls the sponsor,
- a DEFAULT frame does anything other than deploy the sender's own v2 account through the CREATE2 deployer,
- the first SENDER frame is not `usdc.transfer(sponsor, amount)` with `amount` at least `repayUsdc(maxFee)`.

The API adds the checks that need the chain. See [docs/architecture.md](../../../../docs/architecture.md#gas-sponsorship).

## Authorization for Qrypt's APIs

[`server.ts`](server.ts) decides whether a leanSPHINCS key controls an account. It makes no RPC calls. The caller passes `eth_getCode(account)` and, for a v2 account, the 64-byte return of `signer()`.

| Export | What it does |
| --- | --- |
| `accountHoldsKey(state, pk)` | Returns `v2`, `v2-undeployed`, `v1` or `v1-undeployed`, or a reason. A deployed v2 account must report the `0x…81a3` verifier and `keccak256(pk)`. An account with no code must sit at the key's v2 or v1 address. A v2 account rotated to secp256k1 is refused. |
| `needsSigner(code)` | True when the code is the v2 runtime, so the caller must also read `signer()`. |
| `authorizeAccount({account, code, signerWord, pk, digest, signature})` | For recovery and push. `accountHoldsKey`, then a leanSPHINCS check of `signature` over `digest`. |
| `authorizeSponsoredProofs(tx, state)` | For the sponsor. The transaction must carry a valid leanSPHINCS proof over its own signing hash, from a key that `accountHoldsKey` accepts. Other proofs, such as the sponsor's or a rotation's new key, are ignored. |
| `serverVerifySignature(...)` | The signature check that `authorizeAccount` uses for v2 accounts. Described under [Account v2](#api-1). |

Recovery and push requests carry `{pk, signature}`, where `signature` signs the EIP-191 digest of the request's message. `app/api/_account-auth.ts` reads the chain, calls `authorizeAccount`, and fails closed with HTTP 502 when a read fails. No transaction is sent. Only the account's current key passes, so a rotation also changes who can write the account's recovery record.

## Account v3 (devnet-1)

Experimental, and nobody has reviewed it. [`v3.ts`](v3.ts) holds the runtime, its initcode and address, and the calldata builders. It targets EIP-8141 master `d2bd6d42` plus EIPs #12932, the 160-bit leanSPHINCS that devnet-1 runs. The reference client runs 20 v3 cases, valid and invalid, in [`account-v3-report.json`](../../../../spikes/hegota-client/evidence/account-v3-report.json). See [spikes/hegota-client](../../../../spikes/hegota-client/README.md#devnet-1-account-v3). The module imports only `viem`. The frame transaction builder is not here yet: it needs the devnet-1 codec in [`../hegota.ts`](../hegota.ts).

v2 is invalid on master. Its VERIFY calls `TXPARAM(0x08)`, which master removed, and an undefined `TXPARAM` halts. Its `HASCLAIM` takes the claim on the stack. On master, code writes the claim `k ‖ m ‖ key ‖ msg` to memory and calls `HASCLAIM(verifier, offset, length)`. A `msg` of exactly 40 zero bytes stands for the 40-byte signing hash. The claim key is the raw public key, not its hash.

What v3 keeps from v2:

- VERIFY approves the scope that its frame's flags allow, so the same code serves self-paid (flags 3) and sponsored (flags 2) transactions.
- `rotate` and `approveHash` run only when the account calls itself, through its own SENDER frame.
- `isValidSignature` and `approveHash` work as in v2, with the approved-hash mapping at slot 2.
- The account accepts plain ETH from any transaction type. A DEFAULT frame that calls the account stops.
- The address is CREATE2 through `0x4e59…956c` with a zero salt, and the initcode holds the first key, so the address depends only on that key and survives every rotation.

What v3 changes:

- **Storage.** It holds the raw 40-byte key, packed with the verifier into two slots.
- **Interface.** `rotate(address,bytes)` replaces `rotate(address,bytes32)`. `signer()` returns `(address verifier, bytes key)`.
- **Deployment.** No deploy frame: any EOA sends `deployCalldataV3(pk)` to the deployer. The devnet-1 public mempool admits no deploy frame.
- **Keys.** The account accepts only a 40-byte key over the 40-byte signing hash. See [The 40-byte message only](#the-40-byte-message-only).

### Storage

| Slot | Holds |
|---|---|
| 0 | `verifier (20) ‖ 0x2828 ‖ key[0:10]` |
| 1 | `key[10:40] ‖ 0x0000` |
| `keccak256(h ‖ 2)` | `approved[h]`, 1 once `approveHash(h)` has run |

The two claim length bytes sit in storage between the verifier and the key. VERIFY writes slot 0 to memory 0 and slot 1 to memory 32. The claim `0x2828 ‖ key ‖ zero40` then starts at memory 20, followed by fresh zero memory, and VERIFY calls `HASCLAIM(verifier, 20, 82)` with no byte shuffling. `rotate` builds the same two words in memory and stores them.

The initcode is the 29-byte constructor (`INIT_PREFIX_V3`), then the runtime, then the two storage words of the first key. The constructor copies the words into slots 0 and 1 and returns the runtime.

### The 40-byte message only

The account tests one claim form: a 40-byte key (`k = 40`) over the 40-byte signing hash (`m = 40`). It never tests the 32-byte form. The reasons:

- **The leanSPHINCS verifier accepts nothing else.** Under #12932, `0x81a3` takes only `[40, 40]` claims. A 32-byte form for the account's own key could never be proved.
- **The 40-byte hash carries the security target.** ACDE #251 chose a 40-byte signing hash because leanSPHINCS is a 160-bit scheme. An account that matched the 32-byte prefix would depend on a shorter hash than its signature. #12932 also says that accepting only 40-byte messages stops a signature over a padded short message from also proving a longer claim.
- **The only 32-byte protocol verifier is secp256k1.** v2 could rotate to a secp256k1 key. v3 cannot: no `[40, 40]` claim exists under `0x81a1`, so `rotate(0x81a1, …)` always reverts and leaves the key in place. An account that exists to leave ECDSA should not be able to hand itself back to an ECDSA key.
- **It keeps the code small.** The claim header is a constant stored with the key.

The verifier is still stored and can change. Rotation can move the account to any verifier that proves a 40-byte key over the 40-byte hash: a contract verifier, or a final verifier address if `0x81a3` changes at activation (EIP-8141 calls its verifier addresses "provisional devnet assignments").

### Runtime

The runtime is 332 bytes, and its `keccak256` is `0x3d03…8dae`. `RUNTIME_V3_SOURCE` holds the listing. A two-pass assembler in `v3.ts`, copied from v2 so that v3 does not depend on it, assembles it. The frame-only opcodes (APPROVE, TXPARAM, FRAMEPARAM, HASCLAIM) sit only on paths a frame transaction reaches. The views and plain ETH run anywhere, including `eth_call`.

```
00: CALLER == 0xaa -> 45                                   entry point (VERIFY and DEFAULT frames)
07: no calldata -> 43 STOP                                 ETH in from anyone
0c: isValidSignature(bytes32,bytes) -> 74, signer() -> 9f  anyone
25: CALLER != ADDRESS -> 3f REVERT                         the rest: the account's own SENDER frames only
2c: rotate(address,bytes) -> f7, approveHash(bytes32) -> bf, else 3f REVERT
45: FRAMEPARAM(current, MODE) != VERIFY -> 43 STOP
53: mstore(0, sload 0) mstore(32, sload 1)                 claim 0x2828 ‖ key ‖ zero40 at memory 20
5d: HASCLAIM(sload 0 >> 96, 20, 82) == 0 -> 3f REVERT      no proof of the current key over the signing hash
6c: APPROVE(FRAMEPARAM(current, ALLOWED_SCOPE), 0, 0)
74: isValidSignature: approved[calldata 4] ? 0x1626ba7e : 0xffffffff, as a left-aligned word
9f: signer: ABI (address verifier, bytes key), 160 bytes
bf: approveHash: approved[h] = 1, LOG2 HashApproved(bytes32 indexed hash)
f7: rotate: v' = calldata 4; memory[10:32] = v' ‖ 0x2828; memory[32:72] = calldata[100:140]
    HASCLAIM(v', 30, 82) == 0 -> REVERT                    the new key must sign this transaction too
    slot 0 = mload 10, slot 1 = mload 42
    LOG3 SignerRotated(address indexed verifier, bytes32 indexed keccak256(key))
```

How each path is authorized:

- **VERIFY.** The account approves only when the transaction proves the stored key's claim over its own 40-byte signing hash, under the stored verifier. The test resolves the zero message to that hash, so a proof by the right key over any literal message does not pass. In another sender's transaction, a VERIFY frame that targets the account can approve payment only, and only when that transaction carries the account's own proof. That makes a v3 account usable as a sponsor, as in v2.
- **`rotate`.** The SENDER frame can only run after VERIFY approved execution under the current key. The transaction must also prove the new key's claim under the new verifier. The verifier word is compared whole, so a dirty address fails. A zero key fails too, because no claim can have one. `rotate` reads the key at its canonical ABI offset (calldata bytes 100 to 140) and does not check the offset or length words. A different encoding can only install a key that the transaction has proved.
- **`approveHash`.** This works as in v2. The approval is permanent, and a rotation does not clear it.

### API

| Export | What it does |
|---|---|
| `identityV3(pk, verifier?)` → `{address, initcode, runtime}` | The counterfactual account of a 40-byte key. `verifier` defaults to `0x…81a3`. |
| `initCodeV3(pk, verifier?)`, `deployCalldataV3(pk, verifier?)` | The initcode, and `salt ‖ initcode` for a call to `CREATE2_DEPLOYER` |
| `storageWords(pk, verifier?)` → `[slot0, slot1]` | The stored words, for a state check or an override |
| `accountClaim(pk)` | `0x2828 ‖ pk ‖ zero40`: the claim that the lean proof frame must carry, the same one VERIFY tests |
| `rotateCalldata(newPk, verifier?)` | `rotate(verifier, newPk)` for a SENDER frame to the account itself. The transaction also needs a proof frame for `accountClaim(newPk)`. |
| `approveHashCalldata(hash)`, `isValidSignatureCalldata(hash, sig?)`, `SIGNER_CALLDATA` | Calldata |
| `decodeSigner(returnData)` → `{verifier, key}` | Decodes `signer()`. Throws unless the key is 40 nonzero bytes, so an undeployed account (`0x`) throws. |
| `RUNTIME_V3`, `RUNTIME_V3_SOURCE`, `INIT_PREFIX_V3`, `ACCOUNT_V3_ABI`, `SELECTOR_V3`, `EVENT_V3`, `ERC1271_MAGIC`, `ERC1271_FAIL`, `approvedSlot(h)`, `assemble` | Code, ABI and helpers |
| `LEANSPHINCS_VERIFIER`, `CREATE2_DEPLOYER`, `SALT`, `CLAIM_LENGTHS`, `KEY_BYTES`, `MSG_BYTES` | Pinned constants |

### Gas

The figures come from the reference client, on the patched harness described in [the spike](../../../../spikes/hegota-client/README.md#devnet-1-account-v3). The harness does not apply #12973 (the 48 gas per byte proof floor). The fee per gas is 8 and the chain ID is 1337.

| Frame | Execution gas used | State gas used |
|---|---:|---:|
| PROOF (`0x81a3`): 100 warm access + 23,500 verifier, always charged in full | 23,600 | 0 |
| VERIFY (two cold SLOADs, HASCLAIM over 82 bytes, APPROVE) | 4,441 | 0 |
| `rotate` (both slots rewritten, LOG3), with the slots warm from VERIFY | 22,108 | 0 |
| `approveHash` (one fresh slot, LOG2) | 13,570 | 97,920 |
| ETH payment to an existing address | 3,000 | 0 |

| Transaction | Gas used | `maxGas` |
|---|---:|---:|
| Payment, self-paid | 452,712 | 452,712 |
| Payment, a separate payer VERIFY approves payment | 454,696 | 454,696 |
| Rotation (two lean proofs) | 902,824 | 902,824 |
| `approveHash` | 551,720 | 551,720 |
| Deployment, EIP-1559 to the deployer | 762,098 | |

The calldata floor sets every frame transaction's cost. The deployment includes 703,800 state gas: 332 × 1,530 for the code deposit plus 2 × 97,920 for the two slots. PROOF + VERIFY uses 28,041 gas for a payment and 51,641 for a rotation. With a 10,000 VERIFY budget, the declared prefix that `MAX_VERIFY_GAS` (100,000) caps is 33,600 for a payment and 57,200 for a rotation.

### What round 2 adds

`buildV3`: the frames, budgets, fees and sponsorship around these calls. It needs the devnet-1 codec (`sigHash40`, `sigHash`, `encodeClaim`, `leanProofFrame`, `secpProofFrame`, `LEAN_CLAIM_PREFIX`, `LEANSPHINCS_PROOF_GAS`, `FRAME_TX_INTRINSIC_COST`). The wallet's restore flow reads `signer()` through `decodeSigner`.
