# Hegotá reference-client check

**23 December 2026 · Offline.** [`devnet1/`](devnet1) runs [account v3](../../packages/protocol/src/hegota-account/README.md#account-v3) and the transactions Qrypt builds in the Ethereum [execution-specs](https://github.com/ethereum/execution-specs/tree/tests-hegota-devnet%40v1.0.0) reference client, Bogotá fork, at `tests-hegota-devnet@v1.0.0` (`370d8cba2b165287e5c99c9828ece9e869358d5a`). That is the release hegota-devnet-1's clients are tested against. Qrypt runs it as published, with no patch.

Nothing here broadcasts or reads a secret. Every signing key is a public test key: never fund these accounts.

## Devnet-1 account v3

```sh
pnpm test:hegota:client:devnet1     # spikes/hegota-client/devnet1/run.sh, about 20 seconds once cached
```

1. `devnet1/setup.sh` fetches three pins into `~/.cache/qrypt-hegota-devnet1` (override with `QRYPT_HEGOTA_DEVNET1_CACHE`) and stops if either checkout differs from its commit.
   - execution-specs at the release above.
   - py-lean-pq 0.25.0 (leanVM bindings-v0.25.0), which the release locks.
   - ethereum/lean-sphincs at `27c690a43fef4df2077002ab50bbbd0fd5c79f49`, the commit EIP-8141 pins, for its pure-Python reference `verify` (`evm/sphincs.py`).
2. `devnet1/account-v3.ts` gets the three test public keys from the driver. It builds the account bytes and calldata with `v3.ts` only, then runs `devnet1/account_v3.py`, judges each step, and writes [`evidence/account-v3-report.json`](evidence/account-v3-report.json).
3. `devnet1/account_v3.py` builds every transaction from the reference client's own types (`FrameTransaction`, `Frame`, `FeeMarketTransaction`). It takes `max_fee` from `validate_frame_transaction`, hashes with `compute_frame_signature_hash_40`, signs with py-lean-pq, and checks every signature again with lean-sphincs' reference `verify`. It executes the steps in order in one block with `process_transaction`, and makes `eth_call`-style reads after each step. No Qrypt codec is involved in this step.
4. `devnet1/tx-v3.ts` runs what Qrypt builds and signs itself. See [Qrypt-built transactions](#qrypt-built-transactions).

Controls: py-lean-pq 0.25.0 derives the lean-sphincs #117 test vector's public key from its seed, and lean-sphincs' reference `verify` accepts a bindings signature and rejects a tampered one.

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

In `devnet1/tx-v3.ts`, Qrypt builds and signs everything: `buildV3` and `buildSweepV3` build the frames, the TypeScript signer in `packages/lean/hegota` signs with keys from the same seeds (A, B, and C for the new phrase's account), viem signs the sponsor's secp256k1 proof over `sigHash` and the EIP-1559 deploy, mint and top-up. Before each sponsored transaction is sent, `checkSponsoredV3` judges it against the reference chain's own `eth_getCode` and `signer()` reads, as `/api/sponsor` would. [`devnet1/frames_v3.py`](devnet1/frames_v3.py) is a line-oriented driver around `account_v3.py`'s `Chain`: it decodes the raw bytes with the reference client, executes them, and returns receipts, the reference signing hash and gas. The driver asserts that the reference signing hash, transaction hash, intrinsic gas, calldata floor and `max_gas` equal the codec's, and that the maximum fee is exactly `max_gas` at the wallet's price. It then checks frame statuses, payer and balances. A preimage that differs from the release's stops the run at its first shape. It writes [`evidence/tx-v3-report.json`](evidence/tx-v3-report.json).

| Step | Verdict |
|---|---|
| onboarding | Operator EIP-1559 deploy with `deployCalldataV3(A)` and a 100 USDC mint: `RUNTIME_V3`, `signer()` is A. |
| sponsored-payment | `[lean, secp, only_verify, pay, repay, ETH]`: statuses all 1, payer is the sponsor, the repay moves to the sponsor. |
| sponsored-usdc-transfer | The same with a USDC transfer. |
| sponsored-atomic-revert | Approve (ATOMIC_BATCH) then a reverting tEUR transfer: `[1,1,1,1,1,1,0]`, the allowance is 0, the repay persists. |
| sponsored-rotation | Two lean proofs, `rotate(B)`: all 1, `SignerRotated`, `signer()` is B. |
| old-key-after-rotation | Key A after it: `checkSponsoredV3` refuses it and the reference client rejects it. |
| station | `checkStationV3` agrees with the wallet on the top-up and the repay, the sponsor sends the top-up, then `[lean, self_verify, repay, USDC]`: payer is the account, the repay moves. The repay includes the API's own `topUpFeeWei`. |
| station-rotation | The same for `rotate(D)`, with two lean proofs. `signer()` is D. The account still held ETH from the payment before, so it repays less. |
| self | `[lean, self_verify, ETH]`: payer is the account. |
| sponsored-sweep | USDC, tEUR and ETH to the new account in one batch: the old account ends with none of them. |

## Limitations

- The reference client is the Python specification, not a production client. The spike covers block validity, not mempool policy: the `sponsor` shapes are valid in a block, but devnet-1's public mempool refuses them.
- Each run executes one synthetic block over an explicit prestate, as a state test does. It applies no system contracts and validates no header, state root or block-access-list hash.
- Blob transactions and the expiry verifier are not covered.
- EIP-8141 is a draft. Gas constants and encoding hold for this release only.

## Retired

The devnet-0 suite for accounts v1 and v2 no longer compiled once the codec moved to devnet-1, so its code is gone. Its last reports stay as evidence: [`report.json`](evidence/report.json), [`account-report.json`](evidence/account-report.json) and [`account-v2-report.json`](evidence/account-v2-report.json). Commit `28c689a`, before that move, holds the code.
