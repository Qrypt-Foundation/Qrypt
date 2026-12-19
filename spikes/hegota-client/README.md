# Hegotá reference-client check

**14 December 2026 · Offline.** This spike runs transactions encoded by Qrypt's [Hegotá codec](../../packages/protocol/src/hegota.ts) through the Ethereum [execution-specs](https://github.com/ethereum/execution-specs/tree/58942c65b3f1e13b4fc513d5a0b0ab22455ae252) reference client, Bogotá fork, commit `58942c65b3f1e13b4fc513d5a0b0ab22455ae252`. The reference client decodes each transaction, checks it statically, evaluates its proofs and executes it against a prestate. Qrypt code builds the bytes and the reference client judges them. Neither side imports the other.

Nothing in this spike broadcasts or reads a secret. Only `live-probe.ts` opens an RPC connection, and it makes read-only calls. Signing uses public test seeds from Qrypt and upstream (`0x11…11` is `LEANSPHINCS_KEY` in `tests/bogota/eip8141_frame_transactions/proof_helpers.py`).

## Run

The devnet-1 harness is separate, with its own pin and cache. See [Devnet-1 account v3](#devnet-1-account-v3).

```sh
spikes/hegota-client/run.sh
```

The script runs five steps:

1. `setup.sh` fetches execution-specs at the pinned commit into `~/.cache/qrypt-hegota-client/execution-specs` and runs `uv sync --frozen --python 3.12`. Set `QRYPT_HEGOTA_CACHE` to use another location. The repository stays free of dependencies.
2. `pnpm exec tsx spikes/hegota-client/build.ts` builds every case with `encodeHegota`, `leanProofFrame` and `hegotaHashes`. Two cases use the [Qrypt signer](../../packages/lean/hegota/README.md) and a key-bound account. The remaining cases use the upstream reference signer (`execution_testing.LeanSphincsKey` from py-lean-pq 0.23.0b3, called through `sign.py`). It writes `fixtures/cases.json`. Signing is deterministic, so rebuilding reproduces the file byte for byte (SHA-256 `9421628cebd6ed16da43b943a7bd6e8361e978a32f45a2f89284e1c427897852`).
3. `pnpm exec tsx spikes/hegota-client/verify.ts` runs each case through `reference.py`. It checks the verdict, the failing stage and error, that Qrypt's signing hash and transaction hash equal the reference's, and the payment's balance and nonce changes. It writes `evidence/report.json`.
4. `pnpm exec tsx spikes/hegota-client/account.ts` runs the first-spend account cases. See [Account first spend](#account-first-spend).
5. `pnpm exec tsx spikes/hegota-client/account-v2.ts` runs the v2 account cases. See [Account v2](#account-v2).

## Check an external transaction

```sh
spikes/hegota-client/check <0xRAW | @file | -> [more raws…] [options]
```

- A raw transaction can be passed as hex, as `@file` holding hex or JSON with a `raw` field, or as `-` for stdin. Several raw transactions run in order in one block.
- `--static-only` decodes the transaction, runs the static checks and verifies the proofs without executing anything.
- `--alloc FILE` and `--env FILE` take a prestate and block environment as t8n JSON. The default environment uses base fee 7, coinbase `0xc0…c0`, block gas limit 60M and excess blob gas 0.
- With no `--alloc`, the harness prestate funds each sender with 1 ETH and sets its nonce to the transaction's nonce. It installs the harness account, which accepts the first leanSPHINCS claim over the signing hash.
- **The default harness accepts any valid key.** Pass `--account-key 0x<keccak256(pk)>` to pin the key that the account accepts. Pass `--account-nonce N` to set the account's nonce.
- `--chain-id N` sets the block's chain ID. The default is the first transaction's chain ID.
- `--call TO:0xDATA` (repeatable) runs an `eth_call` equivalent after the block executes: a top-level call from `0x…ca11` in an ordinary, non-frame transaction context, over the post-block state, with its changes discarded. Each result appears in `calls[]` as `success`, `error` and `returnData`.

The command prints one JSON report. Receipt frames list `logTopics` alongside the log count. For each transaction, `transactions[]` holds `decoded`, `canonical`, `sigHash`, `txHash`, the frames, `static` (ok or error, intrinsic gas, calldata floor, max gas) and `proofs[]`. Each proof entry holds the verifier, key and resolved message, `gasRequired`, `gasCovered` and `signatureValid` from the native verifier. `execution[]` holds `included`, `error`, the receipt with per-frame status and gas, `allFramesSucceeded` and a balance and nonce `stateDiff`.

The command exits with 0 when every transaction is valid, included and has all frames succeeding. It exits with 1 when the client rejects any transaction and 2 on bad input. Run `setup.sh` once first, or `check` runs it on first use.

## Evidence

Each run first decodes and hashes all five [upstream hash vectors](../../scripts/fixtures/hegota-hashes-58942c65b3.json) in the reference client. Every case below is Qrypt-encoded, except three structural cases that Qrypt's encoder refuses. Those three were re-encoded by hand from the valid payment. In every case that Qrypt's decoder accepts, Qrypt's signing hash and transaction hash equal the reference's.

| Case | Reference verdict |
|---|---|
| qrypt-signed-payment | Qrypt signs a payment with the default proof budget. The reference client credits the recipient 1000 wei. |
| qrypt-altered-value | Increasing the payment by one wei after signing invalidates the claim. |
| valid-payment | Valid. The proof uses 21300 gas, VERIFY approves and SENDER pays 1000 wei to a new account. The sender's nonce goes from 0 to 1. The sender pays gas × 8 + 1000. The coinbase receives gas × 1. |
| valid-with-explicit-vector-proof | Valid. A second proof frame carries the pinned upstream vector over its explicit message. |
| verifier-only-gas | Rejected: `proof frame claim does not hold` |
| proof-gas-one-short (21299) | Rejected: `proof frame claim does not hold` |
| fresh-recipient-without-state-gas | Included. The payment frame fails (`frame 2 status 0`) and the sender still pays fees. |
| tampered-signature (one bit) | Rejected: `proof frame claim does not hold`. The signing hash stays the same. |
| placeholder-signature (zeros) | Rejected: `proof frame claim does not hold` |
| wrong-key | Rejected: `VERIFY frame failed`. The proof is valid but its key differs from the one the account accepts. |
| explicit-message-only | Rejected: `VERIFY frame failed`. No proof covers the signing hash. |
| replay (same transaction twice) | The first copy is included and the second is rejected: `NonceMismatchError` |
| stale-nonce | Rejected: `NonceMismatchError` |
| wrong-chain | Rejected: `WrongChainIdError` |
| insufficient-max-fee | Rejected: `InsufficientMaxFeeError` |
| proof-not-leading (hand-encoded) | Rejected statically: `proof frames must lead the frame list`. Qrypt also rejects it. |
| proof-with-flags (hand-encoded) | Rejected statically: `invalid flags for a proof frame`. Qrypt also rejects it. |
| nonce-key-present (hand-encoded) | Rejected statically: `nonce keys must be empty`. Qrypt also rejects it. |

## Account first spend

[`account.ts`](account.ts) tests the [Hegotá account](../../packages/protocol/src/hegota-account/README.md). It builds each transaction with `build`, signs it with the Qrypt signer's `signHegota` and runs it through `reference.py --alloc`. The prestate holds the canonical CREATE2 deployer at `0x4e59…956c`, a funded account with no code and a recipient that does not exist yet. The chain ID is the live devnet's, `705632405`. For every transaction the script checks that Qrypt's signing hash, transaction hash and `maxGas` equal the reference's. It writes `evidence/account-report.json` and takes about 20 seconds.

| Case | Reference verdict |
|---|---|
| first-spend | Valid. The DEFAULT frame deploys the runtime, VERIFY approves and SENDER pays a fresh recipient 0.001 ETH. The deployed code hash equals `keccak256(runtime)`. The nonce goes from 0 to 2. The sender pays gas used × (7 + 1) plus the value. |
| first-spend-then-repeat | Valid. A second payment at nonce 2 with `active: true` has three frames. The nonce goes from 2 to 3 and the recipient now holds 0.002 ETH. Gas falls from 699,894 to 385,312. |
| live-fees | Valid at the live devnet's quoted fees: a max fee per gas of 2 gwei + 7 and a 2-gwei tip. |
| account-to-account | Valid. Bob's first spend pays Alice's deployed account. Alice's runtime stops for a caller other than the entry point and keeps the value. |
| predeployed-stale-first-spend | Rejected: `NonceMismatchError`. A third party deployed the runtime first, which sets the account's nonce to 1, so the pending first spend is not charged. |
| predeployed-rebuilt-active | Valid. Rebuilt from fresh reads with `active: true` and nonce 1. |
| active-but-undeployed | Rejected: `VERIFY frame failed`. With no code at the address, the protocol default code runs, and it accepts only secp256k1. |
| wrong-key | Rejected: `VERIFY frame failed`. Bob's valid proof over the same signing hash does not satisfy Alice's account. |
| altered-value | Rejected: `proof frame claim does not hold` |
| unsigned-placeholder | Rejected: `proof frame claim does not hold` |
| replay | The first copy is included and the second is rejected: `NonceMismatchError` |
| wrong-chain | Rejected: `WrongChainIdError` |
| fee-underfunded (balance = `maxFee` − 1) | Rejected: `VERIFY frame failed`, because APPROVE refuses payment |
| value-underfunded (balance = `maxCost` − 1) | Included. The SENDER frame fails and the fee is charged. |
| no-deployer | Rejected: `VERIFY frame failed`. The DEFAULT frame calls an empty account, so nothing is deployed. |

Measured frame use for the first spend, as execution gas and state gas: proof 21,300 and 0, deploy 15,180 and 120,870, VERIFY 194 and 0, send 3,000 and 183,600.

## Account v2

[`account-v2.ts`](account-v2.ts) tests [account v2](../../packages/protocol/src/hegota-account/README.md#account-v2). It builds with `buildV2`, signs the lean proofs with `signHegota` and the secp256k1 proofs with viem, and runs `reference.py --alloc` with `--call` reads. The prestate holds the CREATE2 deployer, MockUSDC (runtime snapshotted in [`fixtures/mock-usdc.json`](fixtures/mock-usdc.json) from `contracts/src/MockUSDC.sol`) with 1,000 USDC for Alice's and Bob's accounts, and the funded accounts. The chain ID is 705632405. Every transaction is checked as in `account.ts`: Qrypt's signing hash, transaction hash and `maxGas` must equal the reference's. The script also pins the runtime hash, checks that every frame stays within its budget and that every shape's validation prefix is under 100,000, and runs eight `serverVerifySignature` cases. It writes `evidence/account-v2-report.json` and takes about 30 seconds.

| Case | Reference verdict |
|---|---|
| v2-first-spend | Valid. Deploy stores the signer, VERIFY (flags 3) approves, SENDER pays a fresh recipient. The code hash, nonce (0 to 2) and fee plus value are checked. `signer()` returns `(0x…81a3, keccak256(pk))`. A non-frame call with empty calldata succeeds, and one with an unknown selector reverts. |
| v2-first-spend-sponsored-erc20 | Valid. The account has no ETH. The sponsor's secp256k1 proof and VERIFY (flags 1) pay, and the account's VERIFY uses flags 2. MockUSDC `transfer(sponsor, 2 USDC)` repays the sponsor. The payer is the sponsor, the sponsor's ETH falls by gas × 8, the sponsor's nonce stays put, and the account ends with 0 ETH and 998 USDC. |
| v2-repeat-payment | Valid at nonce 2, with three frames. |
| v2-erc20-transfer | Valid. `balanceOf(recipient)` is 5 USDC. |
| v2-atomic-batch-rollback | Pay, then `approveHash`, then a transfer above the balance, as an atomic batch. Included with `frame 4 status 0`, and the frame statuses are 1, 1, 0. The payment and the approval are rolled back (`isValidSignature` returns `0xffffffff`). The nonce goes from 2 to 3, and only the fee leaves the account. |
| v2-non-atomic-control | The same calls without the flag. The first two stay, and the third fails alone. |
| v2-approve-hash | Valid. `isValidSignature(H, 0x)` returns `0x1626ba7e`, another hash returns `0xffffffff`, and the frame logs `HashApproved(H)`. |
| v2-rotation | Valid. Proofs come from the old key and the new key. `signer()` then returns the new key hash, and the frame logs `SignerRotated`. |
| v2-rotation-without-new-key-proof | The rotate frame fails (`frame 2 status 0`) and the key is unchanged. |
| v2-rotation-wrong-new-key-proof | A valid proof by a third key does not count (`frame 3 status 0`). The key is unchanged. |
| v2-old-key-after-rotation | Rejected: `VERIFY frame failed`. |
| v2-new-key-after-rotation | Valid. The new key pays from the same address, with the nonce going from 3 to 4. |
| v2-rotation-to-secp256k1 | Valid. `rotate(0x…81a1, address)` with that address's secp256k1 proof changes both slots. The next payment carries only a secp256k1 proof. |
| v2-stranger-rotate-and-approve | Bob's account calls `rotate`, with a valid proof by the would-be key, and `approveHash` on Alice's account. Both frames fail. Alice's signer and approvals are unchanged, and non-frame `eth_call`s of both revert. |
| v2-eth-in-from-another-account | Valid. Bob's account pays Alice's deployed account. |
| v2-sponsor-unsigned | Rejected: `proof frame claim does not hold`. |
| v2-wrong-key | Rejected: `VERIFY frame failed`. |
| v2-replay | The first copy is included and the second is rejected: `NonceMismatchError`. |
| v2-wrong-chain | Rejected: `WrongChainIdError`. |

The measured gas for each shape is in the [account README](../../packages/protocol/src/hegota-account/README.md#gas).

### Live devnet, read-only

[`live-probe.ts`](live-probe.ts) calls only `eth_chainId`, `eth_getBlockByNumber`, `eth_getCode`, `eth_getBalance`, `eth_getTransactionCount`, `eth_call`, `eth_estimateGas` and `web3_clientVersion`, and refuses any other method. On 15 December 2026 it found the following:

- The RPC endpoint is an eRPC proxy, and the client reported Erigon `3.10.0-dev-d9af3c5e`. The chain ID `705632405` and genesis `0x5007…a758` match `hegotaDevnet0`.
- The CREATE2 deployer `0x4e59…956c` holds the canonical runtime and has nonce `0x495`.
- The live RPC does not tell valid transactions from invalid ones, so it cannot judge them. `eth_call` returned `0x` for the signed first spend and for every negative control. `eth_estimateGas` returned `0xd7b26` (exactly `maxGas`) for the valid case from one upstream, and `0x32af0` for every case from another. Frame objects in call arguments use the field names `executionGas` and `stateGas`.

In the last 60 blocks, 2,119 of 2,149 transactions were frame transactions. An ad hoc scan of blocks 1 to 3,024, whose script is not kept in the repository, found 32,346 leanSPHINCS proof frames to `0x…81a3` (the sampled ones budget 21,300) and 1,130 frames targeting the deployer. Nine included transactions deploy their sender before VERIFY in the shape `build` uses: nonce 0, a `0x81a3` proof, a DEFAULT frame to `0x4e59` with a zero salt, then VERIFY, with every frame succeeding. They appear in blocks 715 to 1,816, for example `0x9a91b734…8ed0`. Live lean accounts run the same VERIFY logic as Qrypt's runtime but read the key from slot 0, for example `0xb81e…4c03`.

## Devnet-1 account v3

**19 December 2026 · Offline.** [`devnet1/`](devnet1) runs [account v3](../../packages/protocol/src/hegota-account/README.md#account-v3) in the reference client at the rules devnet-1 targets: EIP-8141 master `d2bd6d42` plus EIPs #12932. It uses a separate pin, cache and Python driver, and leaves the devnet-0 harness above unchanged.

```sh
pnpm test:hegota:client:devnet1     # spikes/hegota-client/devnet1/run.sh, about 10 seconds once cached
```

1. `devnet1/setup.sh` fetches three pins into `~/.cache/qrypt-hegota-devnet1` (override with `QRYPT_HEGOTA_DEVNET1_CACHE`). It resets the checkout's tracked files and applies [`devnet1/eels.patch`](devnet1/eels.patch) on every run.
   - execution-specs at the head of [PR #4209](https://github.com/ethereum/execution-specs/pull/4209): `spencer-tb/execution-specs`, branch `feat/frames-40-byte-sig-hash`, commit `23830a1999da3dcdb1b4b64254d53e42c0aa3df4`. No `devnets/hegota/1` branch exists yet.
   - py-lean-pq 0.25.0 (leanVM bindings-v0.25.0, the devnet-1 crypto), installed over the locked 0.23.0b3 after `uv sync --frozen`.
   - ethereum/lean-sphincs at `27c690a43fef4df2077002ab50bbbd0fd5c79f49`, the commit #12932 pins, for its pure-Python reference `verify` (`evm/sphincs.py`).
2. `devnet1/account-v3.ts` gets the three test public keys from the driver. It builds the account bytes and calldata with `v3.ts` only, then runs `devnet1/account_v3.py`, judges each step, and writes [`evidence/account-v3-report.json`](evidence/account-v3-report.json).
3. `devnet1/account_v3.py` builds every transaction from the reference client's own types (`FrameTransaction`, `Frame`, `FeeMarketTransaction`). It takes `max_fee` from `validate_frame_transaction`, hashes with `compute_frame_signature_hash_40`, signs with py-lean-pq, and checks every signature again with lean-sphincs' reference `verify`. It executes the steps in order in one block with `process_transaction`, and makes `eth_call`-style reads after each step. No Qrypt codec is involved. The devnet-1 port of [`hegota.ts`](../../packages/protocol/src/hegota.ts) is still in progress, so the reference client builds the transactions itself.

### What `eels.patch` changes

PR #4209 is behind master in three ways that matter to an account, and it lacks #12932. The patch touches four files:

| Change | Source | Files |
|---|---|---|
| `HASCLAIM` resolves the memory claim before comparing it, so a `msg` of exactly 32 or 40 zero bytes stands for the signing hash. #4209 compares the slice literally, so VERIFY code could not test for the signing hash without `TXPARAM(0x08)`. A slice that is not exactly one valid claim matches nothing. | EIP-8141 master (`HASCLAIM` section, as merged in #12931) | `vm/instructions/frame.py` |
| `TXPARAM` 0x08 (`SIG_HASH`) and 0x10 (`SIG_HASH_LAST32`) removed, so they halt as undefined parameters | EIPs #12958 | `vm/instructions/frame.py` |
| `FRAME_TX_INTRINSIC_COST` 12,000 to 9,000 | EIPs #12966 | `vm/gas.py` |
| leanSPHINCS 160-bit: a 40-byte key, a 40-byte message passed unpadded, a 6,772-byte signature, `[40, 40]` claim lengths, and 23,500 verifier gas | EIPs #12932 (head `4cebdca7c`), lean-sphincs `27c690a4` | `crypto/lean_sphincs.py`, `vm/protocol_verifiers/leansphincs.py`, `vm/gas.py` |

The patch leaves out the other devnet-1 blockers. #12973 (48 gas per byte proof floor) changes totals but no account logic. #12974 changes the transaction hash. #12975 adds the default account. The SELFDESTRUCT ban (#12946) is not in #4209 and the account never uses it. The report records the patch's SHA-256.

Controls: py-lean-pq 0.25.0 derives the lean-sphincs #117 test vector's public key from its seed, and lean-sphincs' reference `verify` accepts a bindings signature and rejects a tampered one. Two mutation runs fail as expected. With the unpatched #4209, the first payment is rejected with `proof frame claim does not hold`, because the 144-bit verifier rejects the 160-bit proof. With VERIFY's `HASCLAIM` offset moved by one byte, the payment is rejected with `VERIFY frame failed`.

### Cases

The prestate holds the canonical deployer, a funded operator EOA, ETH at the counterfactual account address, a recipient, and two 9-byte fixture contracts that approve whatever scope their frame allows (a payer and an outsider). The chain ID is 1337. Keys are py-lean-pq `from_seed` of `0x11…11` (A), `0x22…22` (B) and `0x33…33` (C).

| Step | Verdict |
|---|---|
| signer-before-deploy | Counterfactual: no code, signer() returns nothing, the address already holds ETH. |
| deploy | Operator EIP-1559 tx to the Arachnid deployer, salt 0: code is RUNTIME_V3 at identityV3(A).address, signer() is (0x81a3, A). |
| verify-key-a | PROOF(A over sigHash40), VERIFY flags 3, payment: valid, the account pays. |
| wrong-key-c | A valid proof by key C: VERIFY reverts, transaction invalid. |
| key-a-over-literal-message | Key A signs a literal 40-byte message instead of the signing hash: invalid. |
| no-proof | No proof frame: invalid. |
| rotate-without-new-key-proof | rotate(B) without B's proof: the rotate frame reverts, the key stays A. |
| outsider-rotate | Another sender, carrying a valid proof by C, calls rotate(C) from a SENDER frame (reverts) and a DEFAULT frame (stops): key stays A. |
| outsider-rotate-call | eth_call rotate from 0x…ca11 reverts. |
| outsider-approve-hash-call | eth_call approveHash from 0x…ca11 reverts. |
| unknown-selector-call | Unknown selector reverts. |
| rotate-dirty-verifier | rotate(B) whose verifier word has an upper byte set, with both proofs present: HASCLAIM compares the whole word, so it reverts. |
| rotate-a-to-b | PROOF(A), PROOF(B), VERIFY, rotate(0x81a3, B): valid, SignerRotated logged, signer() is (0x81a3, B). |
| old-key-a-after-rotate | Key A after the rotation: invalid. |
| new-key-b | Key B after the rotation: valid. |
| sponsored-key-b | VERIFY flags 2 (execution only) and a separate payer VERIFY flags 1: the account approves only the scope its frame allows and pays only the value. |
| approve-hash | approveHash(h) from the account's own SENDER frame: approved[h] = 1, HashApproved logged. |
| is-valid-signature-approved | isValidSignature(h, any) returns 0x1626ba7e. |
| is-valid-signature-other | isValidSignature(other) returns 0xffffffff. |
| receive-eth | Plain ETH from an EIP-1559 tx: accepted. |

The measured gas is in the [account README](../../packages/protocol/src/hegota-account/README.md#account-gas).

### Qrypt-built transactions

`devnet1/tx-v3.ts` runs second. Here Qrypt builds and signs everything: `buildV3` and `buildSweepV3` build the frames, the TypeScript signer in `packages/lean/hegota` signs with keys from the same seeds (A, B, and C for the new phrase's account), viem signs the sponsor's secp256k1 proof over `sigHash` and the EIP-1559 deploy, mint and top-up. Before each sponsored transaction is sent, `checkSponsoredV3` judges it against the reference chain's own `eth_getCode` and `signer()` reads, as `/api/sponsor` would. [`devnet1/frames_v3.py`](devnet1/frames_v3.py) is a line-oriented driver around `account_v3.py`'s `Chain`: it decodes the raw bytes with the reference client, executes them, and returns receipts, the reference signing hash and gas. The driver asserts that the reference `sigHash40` and intrinsic execution gas equal the codec's, then checks frame statuses, payer and balances. It writes [`evidence/tx-v3-report.json`](evidence/tx-v3-report.json).

| Step | Verdict |
|---|---|
| onboarding | Operator EIP-1559 deploy with `deployCalldataV3(A)` and a 100 USDC mint: `RUNTIME_V3`, `signer()` is A. |
| sponsored-payment | `[lean, secp, only_verify, pay, repay, ETH]`: statuses all 1, payer is the sponsor, the repay moves to the sponsor. |
| sponsored-usdc-transfer | The same with a USDC transfer. |
| sponsored-atomic-revert | Approve (ATOMIC_BATCH) then a reverting tEUR transfer: `[1,1,1,1,1,1,0]`, the allowance is 0, the repay persists. |
| sponsored-rotation | Two lean proofs, `rotate(B)`: all 1, `SignerRotated`, `signer()` is B. |
| old-key-after-rotation | Key A after it: `checkSponsoredV3` refuses it and the reference client rejects it. |
| station | Sponsor tops the account up with 0.001 ETH, then `[lean, self_verify, repay, USDC]`: payer is the account, the repay moves. |
| self | `[lean, self_verify, ETH]`: payer is the account. |
| sponsored-sweep | USDC, tEUR and ETH to the new account in one batch: the old account ends with none of them. |

## Findings for the codec

- **Qrypt now budgets 21,300 gas for leanSPHINCS proof frames.** The reference client charges 100 for warm access and 21,200 for verification. The suite checks both the old 21,200 budget and the 21,299 boundary fail.
- A payment to an address that does not exist needs 183600 state gas (`StateGasCosts.NEW_ACCOUNT`) on the SENDER frame. Without it the transaction is still included and charged, but the transfer fails. Qrypt's codec has no gas policy, so the wallet's gas estimation has to budget for this.

## Limitations

- The reference client is the Python specification, not a production client. No production client for this revision was available to run. The spike covers block-level validity, not mempool admission policy.
- Each run executes one synthetic block over the harness prestate, as a state test does. It applies no system contracts and validates no header, state root or block-access-list hash.
- The harness account (`harness_account_code` in `reference.py`) is a 54-byte test contract that runs `HASCLAIM(0x81a3, key, SIG_HASH)` and then `APPROVE(3)`. It is not Qrypt's account. The account cases use the 79-byte runtime from [`hegota-account`](../../packages/protocol/src/hegota-account/README.md), which nobody has reviewed. It has no recovery.
- All signing keys are public fixtures. Never fund these accounts.
- `build.ts` uses chain ID 0x8141, which is arbitrary. `account.ts` uses devnet-0's 705632405, but the pinned spec and the live fork were not compared. Nothing was broadcast. Blob transactions and the expiry verifier are not covered. secp256k1 proofs are covered only by the v2 sponsor and rotation cases.
- EIP-8141 is a draft. Gas constants and encoding are only valid for commit 58942c65b3.
