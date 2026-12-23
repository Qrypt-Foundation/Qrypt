# Hegotá devnet-1 Qrypt account

Experimental, and nobody has reviewed it. This folder holds Qrypt's account on Hegotá devnet-1 (account v3), its frame transactions in the shapes the public mempool recognizes, the gas sponsor's policy and the signature check behind Qrypt's own APIs. Rules: EIP-8141 at `19ca3abf`, as the execution-specs release `tests-hegota-devnet@v1.0.0` runs it, with the codec in [`../hegota.ts`](../hegota.ts). The reference client runs every shape below; see [spikes/hegota-client](../../../../spikes/hegota-client/README.md#devnet-1-account-v3).

| File | Holds |
| --- | --- |
| [`v3.ts`](v3.ts) | [Account v3](#account-v3): the runtime, with the raw 40-byte key in storage, rotation and ERC-1271 approved hashes |
| [`tx-v3.ts`](tx-v3.ts) | [Transactions](#transactions): `buildV3`, the call helpers, rotation and the sweep |
| [`sponsor.ts`](sponsor.ts) | [Sponsorship](#sponsorship): `checkStationV3` and `checkSponsoredV3`, what the sponsor checks before it commits ETH |
| [`server.ts`](server.ts) | [Authorization](#authorization-for-qrypts-apis): the recovery and push auth check |
| [`index.ts`](index.ts) | Re-exports the above, plus `CREATE2_DEPLOYER_RUNTIME` |

Devnet-1 has only v3. The v1 and v2 accounts of devnet-0 and their builders are gone (ADR 0001); their evidence stays in `spikes/hegota-client/evidence`.

The module is browser-safe. It imports only `viem`, the codec and [`packages/lean/hegota`](../../../lean/hegota/README.md). It makes no RPC calls, holds no keys, does not sign and does not broadcast. `v3.test.ts` holds its offline tests (`pnpm test:hegota:account`).

## Account v3

Experimental, and nobody has reviewed it. [`v3.ts`](v3.ts) holds the runtime, its initcode and address, and the calldata builders. It targets EIP-8141 at `19ca3abf`, the version devnet-1 runs. The reference client runs 20 v3 cases, valid and invalid, in [`account-v3-report.json`](../../../../spikes/hegota-client/evidence/account-v3-report.json). See [spikes/hegota-client](../../../../spikes/hegota-client/README.md#devnet-1-account-v3).

v2 is invalid on master. Its VERIFY calls `TXPARAM(0x08)`, which master removed, and an undefined `TXPARAM` halts. Its `HASCLAIM` takes the claim on the stack. On master, code writes the claim `k ‖ m ‖ key ‖ msg` to memory and calls `HASCLAIM(verifier, offset, length)`. A `msg` of exactly 40 zero bytes stands for the 40-byte signing hash. The claim key is the raw public key, not its hash.

What v3 keeps from v2:

- VERIFY approves the scope that its frame's flags allow, so the same code serves self-paid (flags 3) and sponsored (flags 2) transactions.
- `rotate` and `approveHash` run only when the account calls itself, through its own SENDER frame.
- `isValidSignature` and `approveHash` work as in v2, with the approved-hash mapping at slot 2.
- The account accepts plain ETH from any transaction type. A DEFAULT frame that calls the account stops.
- Other callers get only `isValidSignature` and `signer()`. Any other selector reverts, including `onERC721Received` and `onERC1155Received`, so safe transfers of ERC-721 and ERC-1155 tokens to the account revert.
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
| `LEANSPHINCS_VERIFIER`, `CREATE2_DEPLOYER`, `SALT`, `CLAIM_LENGTHS`, `KEY_BYTES`, `MSG_BYTES` | Pinned constants. The verifier and the sizes are re-exported from `packages/lean/hegota`, the deployer and the salt from [`../create2.ts`](../create2.ts); `pnpm test:profiles` checks that every copy agrees. |

### Account gas

The figures come from the reference client, execution-specs `tests-hegota-devnet@v1.0.0`, run as [the spike](../../../../spikes/hegota-client/README.md#devnet-1-account-v3) describes. The fee per gas is 8 and the chain ID is 1337.

| Frame | Execution gas used | State gas used |
|---|---:|---:|
| PROOF (`0x81a3`): 100 warm access + 23,500 verifier, always charged in full | 23,600 | 0 |
| VERIFY (two cold SLOADs, HASCLAIM over 82 bytes, APPROVE) | 4,441 | 0 |
| `rotate` (both slots rewritten, LOG3), with the slots warm from VERIFY | 22,108 | 0 |
| `approveHash` (one fresh slot, LOG2) | 13,570 | 97,920 |
| ETH payment to an existing address | 3,000 | 0 |

| Transaction | Gas used | `maxGas` |
|---|---:|---:|
| Payment, self-paid | 347,360 | 347,360 |
| Payment, a separate payer VERIFY approves payment | 349,344 | 349,344 |
| Rotation (two lean proofs) | 689,120 | 689,120 |
| `approveHash` | 446,368 | 446,368 |
| Deployment, EIP-1559 to the deployer | 762,098 | |

The calldata floor sets every frame transaction's cost. The deployment includes 703,800 state gas: 332 × 1,530 for the code deposit plus 2 × 97,920 for the two slots. PROOF + VERIFY uses 28,041 gas for a payment and 51,641 for a rotation. With a 10,000 VERIFY budget, the declared prefix that `MAX_VERIFY_GAS` (100,000) caps is 33,600 for a payment and 57,200 for a rotation.

## Transactions

`buildV3(params)` returns `{ tx, repay, topUp }`: the unsigned transaction, with zero proofs, the test USDC it repays, and the ETH the gas station must send first (0 unless `station`). Sign it with `signHegota(tx, signer)` once per leanSPHINCS key, in any order, then fill the sponsor's proof with `fillSecpProof(tx, sponsor, signature)`. The signing hash commits only to proof lengths, so no signature changes what another signed.

| `payment.kind` | Frames | Who pays |
| --- | --- | --- |
| `sponsor` | `proof(lean)`, `proof(secp, sponsor)`, `only_verify` (flags 2), `pay` (VERIFY to the sponsor, flags 1), repay, calls | The sponsor EOA's default code, repaid in USDC |
| `station` | `proof(lean)`, `self_verify` (flags 3), repay, calls | The account, in its own ETH and a top-up from the gas station for the part it lacks, repaid in USDC |
| `self` | `proof(lean)`, `self_verify` (flags 3), calls | The account, in ETH |

Extra lean proofs (a rotation's new key) follow the account's proof. There is no deploy frame: onboarding deploys every account first. The prefix carries no ATOMIC_BATCH flag. The repay is `transfer(sponsor, repay)` to test USDC, a SENDER frame outside any batch, so a failed batch still repays. With `atomic`, every call but the last gets ATOMIC_BATCH.

`buildV3` refuses a prefix whose `limits.execution` sum is over `MAX_VERIFY_GAS` (100,000); data costs do not count. The maximum fee is `maxFeePerGas × maxGas(tx)`.

**The repay.** The repay is calldata, so it raises the maximum fee that it repays, and calldata is priced by its nonzero bytes, so repeating the sum may never settle. `buildV3` fixes the fee first, priced with the widest amount in place of the repay, then computes the repay exactly. The maximum fee is a few gas above `maxGas(tx)` for it, and never below.

- `sponsor`: `repay = repayUsdc(maxFee)`.
- `station`: `value` is the ETH the calls send to other addresses. `topUp = max(0, maxFee + value - balance)` and `repay = repayUsdc(topUp + topUpFeeWei)`, where `topUpFeeWei` is the flat cost of the sponsor's transfer. When `topUp` is 0 the account can pay for itself, so build with `self`. A `value` above `balance` throws: the station pays network fees, not payments.

`repayUsdc` uses the fixed rate (3,000 USDC per ETH in the deployment), rounded up. Unused gas is refunded to the account in ETH, not in USDC.

| Export | What it does |
| --- | --- |
| `buildV3({chainId, account, publicKey, nonce, calls, atomic?, fees: {maxFeePerGas, priorityFeePerGas?}, payment, extraProofs?})` → `{tx, repay, topUp}` | The unsigned transaction. `publicKey` is the current 40-byte key, as `signer()` reports it. |
| `PaymentV3` | `{kind: "self"}`, `{kind: "sponsor", sponsor, usdc, usdcPerEth}` (`SponsorTerms`), or `{kind: "station", ..., balance, topUpFeeWei}` (`StationTerms`) |
| `CallV3` | `{to, value, data, execution?, state?}`. `to: null` is the account itself. Budgets default by shape. |
| `paymentCall`, `erc20TransferCall`, `erc20ApproveCall`, `approveHashCall` | Calls with measured budgets |
| `rotationCallsV3(newPk)` → `{calls, extraProofs}` | `rotate(0x81a3, newPk)` and the new key's proof. Spread both into `buildV3` and sign with both keys. |
| `sweepCalls(to, {eth, tokens})` | Replace recovery phrase: every token, then the ETH. Build with `atomic: true`. |
| `buildSweepV3(params, to, held)` → `{tx, repay, topUp, moved}` | The whole sweep. The repay comes out of the USDC. For `self` the maximum fee comes out of the ETH; for `station` all of the ETH moves and the top-up is the whole maximum fee. A token listed twice is merged. The account ends with none of the tokens; when it pays its own gas it keeps the unused part of the maximum fee in ETH. Throws if the assets cannot cover the fee or nothing would be left to move. |
| `repayUsdc(wei, usdcPerEth)`, `stationTopUp(maxFee, value, balance)`, `valueOut(tx)`, `maxCostV3(tx)`, `prefixExecution(tx)`, `GAS_V3`, `REPAY_GAS`, `repayFrameV3`, `MAX_VERIFY_GAS`, `STORAGE_SET_GAS`, `TIP_WEI` | Pricing and budgets |

### Gas per shape

From `pnpm test:hegota:client:devnet1` ([`tx-v3-report.json`](../../../../spikes/hegota-client/evidence/tx-v3-report.json)): `buildV3` transactions signed in TypeScript, executed by the reference client. The run asserts that `maxGas`, which `buildV3` escrows, equals the reference client's `max_gas`.

| Shape | Frame statuses | Gas used | `maxGas` | Prefix execution |
| --- | --- | ---: | ---: | ---: |
| Sponsored ETH payment | 1 1 1 1 1 1 | 463,568 | 647,168 | 41,700 |
| Sponsored USDC transfer | 1 1 1 1 1 1 | 467,920 | 565,840 | 41,700 |
| Sponsored atomic batch, last call reverts | 1 1 1 1 1 1 0 | 376,656 | 670,416 | 41,700 |
| Sponsored rotation | 1 1 1 1 1 1 1 | 707,216 | 805,136 | 65,300 |
| Station (self-paid, USDC repay) | 1 1 1 1 | 358,560 | 554,400 | 33,600 |
| Station rotation | 1 1 1 1 1 | 695,776 | 793,696 | 57,200 |
| Self-paid ETH payment | 1 1 1 | 347,552 | 531,152 | 33,600 |
| Sponsored sweep (USDC, tEUR, ETH) | 1 1 1 1 1 1 1 1 | 758,656 | 863,424 | 41,700 |

Measured frame gas: lean proof 23,600, secp proof 3,100, account VERIFY 4,441, sponsor `pay` 3,000, USDC repay 29,912 (first sponsor balance), USDC transfer 15,012, `rotate` 22,108. In the atomic batch the approval keeps its status 1 while the batch unrolls it, as the spec says; the allowance reads 0 afterwards and the repay stays paid. At the wallet's price (0.05 gwei) a USDC payment through the station escrows `maxGas` × price, about 0.000028 ETH. From an account with no ETH it repays 0.087 test USDC, the API's `topUpFeeWei` included. The next one repays less, because the unused part of the fee stayed in the account.

## Sponsorship

The sponsor covers the network fee in one of two ways, `SPONSOR_MODE` in the API. `station` is the default. All six clients with a devnet-1 branch refuse the sponsor's `pay` frame, because the public mempool forwards only transactions whose sender approves its own payment (EIP-8141 at `19ca3abf`). `pay` stays for a network or a builder that takes it.

Both policies are pure and throw a reason fit for an API response. Both take `SponsorTerms`, `chainId`, `maxFeeWei`, `maxTipWei` and what the chain says about the sender: `code` (`eth_getCode`) and `signer` (the raw `signer()` return). Both require:

- the right chain, fees and tip within the caps, no blobs, and a sender that is not the sponsor,
- a sender that runs exactly `RUNTIME_V3`, with a leanSPHINCS key,
- a first proof by that key and at most one more lean proof, each claiming the 40-byte signing hash with the exact proof budget, and all of them valid,
- a prefix within `MAX_VERIFY_GAS`,
- a repay that is exactly `usdc.transfer(sponsor, amount)`, no flags, right after the prefix, with at least the budgets `buildV3` gives it (`REPAY_GAS`). A starved repay would halt on its own while the calls after it still ran on the sponsor's ETH,
- only SENDER calls after it, with flags 0 or ATOMIC_BATCH, none touching the sponsor, the last opening no batch.

**`checkStationV3(tx, policy)`** → `{account, repay, value, topUp}`. The prefix is `[lean proofs, self_verify]` (flags 3). `policy` adds `nonce`, `balance`, `usdcBalance` and `topUpFeeWei`. The transaction is complete and signed, so its proof authenticates the request. The nonce must be current, the account must hold the ETH it sends and the USDC it repays, and the repay must cover `topUp + topUpFeeWei`. It throws `StaleTransaction` when only a rebuilt transaction can work.

**`checkSponsoredV3(tx, policy)`** → `{account, repay, digest}`. The prefix is `[lean proofs, secp proof for the sponsor, only_verify, pay]`, and the repay must be at least `repayUsdc(maxFee)`. The digest is `sigHash(tx)`, the first 32 bytes of the SHAKE256 signing hash. The sponsor signs it raw with secp256k1.

The API passes `SPONSOR_MAX_FEE_WEI` (0.0002 ETH, about four rotations at the wallet's price `TIP_WEI`) and `SPONSOR_MAX_TIP_WEI`. It also refuses a maximum fee more than one and a half times what the transaction can cost at the current base fee, so what the sponsor commits is what it can spend.

**Gas station.** `POST /api/station { tx }` sends the account exactly the `topUp` it lacks and answers with the transfer's hash. Then it submits the account's transaction itself, best effort, once the top-up lands. The wallet submits the same bytes. Asking again while the top-up is on its way broadcasts the same transfer again, which can land only once, and a higher fee at the same nonce gets the difference.

**Daily limits** (`app/api/_budget.ts`). The ledger is the chain. Spent today is the sponsor's balance when the UTC day began minus its balance now, plus transfers on their way. Each of its transactions counts as at least 0.00003 ETH, about one payment, so a refill during the day does not start the cap over. A document in the Blob store holds where the day began: one write a day. Shares per account and per network are counted in each function instance's memory.

What these limits do not stop:

- Two instances that race on one transaction can both send its top-up, on a node that shows no pending state. The extra, at most one maximum fee, stays in the account and lowers its next top-ups.
- An account can race another transaction of its own to the same nonce and keep a top-up without repaying. The daily limits bound the loss.
- The account's USDC can leave by an old allowance before the transaction lands. The repay then reverts and the calls still run. The loss is at most that maximum fee. Only a sponsor contract that collects in its own VERIFY frame could enforce the repay.

## Authorization for Qrypt's APIs

Recovery and push writes carry `auth: { pk, signature }`. `pk` is the account's current 40-byte key. `signature` is its 6,772-byte leanSPHINCS signature of `authMessage40(message)`, where `message` is the route's text (`recoveryMessage(...)` or `pushMessage(...)`) and

```
authMessage40(message) = SHAKE256("\x19Ethereum Signed Message:\n" ‖ len(message) ‖ message, 40 bytes)
```

The EIP-191 preimage starts with `0x19` and a frame transaction's signing preimage with `0x06`, so an auth signature never doubles as a transaction signature. The wallet signs with `signDigest(signer, authMessage40(message))`.

| Export | What it does |
| --- | --- |
| `authMessage40(message)` | The 40-byte message to sign |
| `accountHoldsKey({account, code, signer}, pk)` | `v3` when the account runs `RUNTIME_V3` and `signer()` is `(0x…81a3, pk)`; `v3-undeployed` when it has no code and sits at `identityV3(pk)`; otherwise a reason |
| `authorizeAccount({account, code, signer, pk, message, signature})` | `accountHoldsKey`, then the 0x81a3 check of `0x2828 ‖ pk ‖ message ‖ signature` |
| `needsSigner(code)` | True for `RUNTIME_V3`, so the caller also reads `signer()` |

`app/api/_account-auth.ts` reads the chain, calls `authorizeAccount`, and fails closed with HTTP 502 when a read fails. Only the current key passes, so a rotation also changes who can write the account's records.

