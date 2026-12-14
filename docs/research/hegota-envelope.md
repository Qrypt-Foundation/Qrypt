# Phase 3 · Hegotá proof frames

**13 December 2026 · Offline interoperability** — Run `pnpm test:profiles`. The [codec](../../packages/protocol/src/hegota.ts) targets Ethereum execution-specs [58942c65b3](https://github.com/ethereum/execution-specs/blob/58942c65b3f1e13b4fc513d5a0b0ab22455ae252/src/ethereum/forks/bogota/transactions/frame_transaction.py). [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141) is a draft. Compare revisions explicitly.

Both Daisugi and this Hegotá revision use type 0x06. Daisugi has eight outer fields including its signature list. Hegotá has seven and carries proofs in leading frames. The [Daisugi decoder](../../packages/frametx/src/tx.ts) now refuses other outer shapes and unsupported blob payloads. The Hegotá decoder checks canonical encoding and rejects keyed nonces for this revision. No wallet network selection changed.

## Evidence

The [tests](../../scripts/check-profiles.ts) reproduce all five [upstream vectors](https://github.com/ethereum/execution-specs/blob/58942c65b3f1e13b4fc513d5a0b0ab22455ae252/tests/bogota/eip8141_frame_transactions/transaction_hash_vectors.json). The [local copy](../../scripts/fixtures/hegota-hashes-58942c65b3.json) has SHA-256 `3a5360d7a05b1139e922e84ea5a9d1f4efe0c6f032a3a99df54b395c5316200d`.

- Decode and re-encode every transaction. Compare the signing hash, individual proof hashes, witness hash and transaction identifier with [Ethereum's test cases](https://github.com/ethereum/execution-specs/blob/58942c65b3f1e13b4fc513d5a0b0ab22455ae252/tests/bogota/eip8141_frame_transactions/test_transaction_hash.py).
- Replace a fixed-length placeholder. The signing hash stays constant while the transaction identifier changes. Changing proof length changes the signing hash. A zero message in a claim resolves to the signing hash.
- Construct a leanSPHINCS proof frame for the [provisional verifier](https://github.com/ethereum/execution-specs/blob/58942c65b3f1e13b4fc513d5a0b0ab22455ae252/src/ethereum/forks/bogota/vm/protocol_verifiers/__init__.py) using the [pinned key and signature](../../scripts/fixtures/hegota-58942c65b3.json). Test the explicit vector message separately from the synthetic signing-hash case. The synthetic proof is only a serialization test.
- Reject misplaced proof frames, nonzero proof flags or state gas, truncated claims, zero claim keys, mixed signature lengths and cross-revision envelopes.

## Remaining gates

The [14 December follow-up](phase-3.md) adds offline signing and reference execution. Live Hegotá signing, RPC submission and mempool admission remain outside this test. The codec covers wire structure and selected static constraints. It does not evaluate execution, gas floors, blob availability, proof validity or chain activation. Before enabling the wallet, pin the network and fork window, reproduce a valid signed payment and invalid-proof cases on an independent client, and review the account template and recovery behavior. [Phase 1](ethereum-upgrades.md) explains why a Daisugi backup cannot be silently relabeled for another verifier.
