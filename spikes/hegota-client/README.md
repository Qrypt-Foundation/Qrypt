# Hegotá reference-client check

**14 December 2026 · Offline.** This spike runs transactions encoded by Qrypt's [Hegotá codec](../../packages/protocol/src/hegota.ts) through the Ethereum [execution-specs](https://github.com/ethereum/execution-specs/tree/58942c65b3f1e13b4fc513d5a0b0ab22455ae252) reference client, Bogotá fork, commit `58942c65b3f1e13b4fc513d5a0b0ab22455ae252`. The reference client decodes each transaction, checks it statically, evaluates its proofs and executes it against a prestate. Qrypt code builds the bytes and the reference client judges them. Neither side imports the other.

Nothing in this spike broadcasts, opens an RPC connection or reads a secret. Signing uses public test seeds from Qrypt and upstream (`0x11…11` is `LEANSPHINCS_KEY` in `tests/bogota/eip8141_frame_transactions/proof_helpers.py`).

## Run

```sh
spikes/hegota-client/run.sh
```

The script runs three steps:

1. `setup.sh` fetches execution-specs at the pinned commit into `~/.cache/qrypt-hegota-client/execution-specs` and runs `uv sync --frozen --python 3.12`. Set `QRYPT_HEGOTA_CACHE` to use another location. The repository stays free of dependencies.
2. `pnpm exec tsx spikes/hegota-client/build.ts` builds every case with `encodeHegota`, `leanProofFrame` and `hegotaHashes`. Two cases use the [Qrypt signer](../../packages/lean/hegota/README.md) and a key-bound account. The remaining cases use the upstream reference signer (`execution_testing.LeanSphincsKey` from py-lean-pq 0.23.0b3, called through `sign.py`). It writes `fixtures/cases.json`. Signing is deterministic, so rebuilding reproduces the file byte for byte (SHA-256 `9421628cebd6ed16da43b943a7bd6e8361e978a32f45a2f89284e1c427897852`).
3. `pnpm exec tsx spikes/hegota-client/verify.ts` runs each case through `reference.py`. It checks the verdict, the failing stage and error, that Qrypt's signing hash and transaction hash equal the reference's, and the payment's balance and nonce changes. It writes `evidence/report.json`.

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

The command prints one JSON report. For each transaction, `transactions[]` holds `decoded`, `canonical`, `sigHash`, `txHash`, the frames, `static` (ok or error, intrinsic gas, calldata floor, max gas) and `proofs[]`. Each proof entry holds the verifier, key and resolved message, `gasRequired`, `gasCovered` and `signatureValid` from the native verifier. `execution[]` holds `included`, `error`, the receipt with per-frame status and gas, `allFramesSucceeded` and a balance and nonce `stateDiff`.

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

## Findings for the codec

- **Qrypt now budgets 21,300 gas for leanSPHINCS proof frames.** The reference client charges 100 for warm access and 21,200 for verification. The suite checks both the old 21,200 budget and the 21,299 boundary fail.
- A payment to an address that does not exist needs 183600 state gas (`StateGasCosts.NEW_ACCOUNT`) on the SENDER frame. Without it the transaction is still included and charged, but the transfer fails. Qrypt's codec has no gas policy, so the wallet's gas estimation has to budget for this.

## Limitations

- The reference client is the Python specification, not a production client. No production client for this revision was available to run. The spike covers block-level validity, not mempool admission policy.
- Each run executes one synthetic block over the harness prestate, as a state test does. It applies no system contracts and validates no header, state root or block-access-list hash.
- The harness account (`harness_account_code` in `reference.py`) is a 54-byte test contract that runs `HASCLAIM(0x81a3, key, SIG_HASH)` and then `APPROVE(3)`. It is not a reviewed Qrypt Hegotá account template, and none exists yet. Recovery behavior is untested.
- All signing keys are public fixtures. Never fund these accounts.
- Chain ID 0x8141 is arbitrary. No network or fork window is pinned. Blob transactions, the expiry verifier and secp256k1 proofs are not covered.
- EIP-8141 is a draft. Gas constants and encoding are only valid for commit 58942c65b3.
