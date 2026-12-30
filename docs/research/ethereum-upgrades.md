# 18 · Ethereum upgrades and the Qrypt account boundary

[Research index](README.md) · 13 December 2026 · Phase 1

**Decision.** Make self-paid leanSPHINCS on Daisugi the default web account. Add each new execution environment as a reviewed combination of network, transaction format, account code and signer. A network name or algorithm name alone cannot identify the bytes to sign.

## What changed upstream

The [Ethereum Foundation plan](https://pq.ethereum.org/plan/#devnets) separates execution-layer wallet work on Daisugi and Hegotá from validator experiments on the PQ consensus devnets. Validator leanXMSS registrations do not provide a user account signing API. [Ethereum’s frame transaction brief](https://pq.ethereum.org/briefs/eip8141/) describes programmable validation and warns that the draft and reference signer parameters diverge. The [Hegotá test release v0.1.0](https://github.com/ethereum/execution-specs/releases/tag/tests-hegota-devnet%40v0.1.0) and its [verifier implementation](https://github.com/ethereum/execution-specs/blob/58942c65b3/src/ethereum/forks/bogota/vm/protocol_verifiers/leansphincs.py) are the concrete compatibility targets here. A test release establishes neither public RPC availability nor final mainnet behavior.

| Boundary | Qrypt Daisugi | Hegotá devnet-0 test release v0.1.0 |
| --- | --- | --- |
| Envelope | [Signature list with an arbitrary signature](../../packages/frametx/src/tx.ts) | [Proof frames](https://github.com/ethereum/execution-specs/pull/4123) |
| Key | 32 bytes in account code or storage | Claim commits to the Keccak hash of a 36-byte key |
| Signed message | 32-byte digest | Digest followed by four zero bytes |
| Proof material | 7,740-byte signature passed to a contract | 36-byte public key followed by 5,646-byte signature |
| Verification | [Custom account](../../spikes/first-payment/custom/LeanAccount.yul) calls a pinned contract | Native verifier input of 5,746 bytes, 21,200 gas for verification alone |

The earlier [cross-verifier experiment](lean-profiles.md) found the message mapping unresolved. The December 11 release specifies right padding for its particular revision. It also removed the native P-256 verifier at 0x81a2. Browser passkey unlock and a protocol accepting a passkey signature are separate capabilities. Never infer native verification merely because an address exists. [EIP-8250](https://eips.ethereum.org/EIPS/eip-8250) is another reason to keep nonce handling in the transaction implementation. The current default uses the ordinary sender nonce only.

## Implemented boundary

- The [registry](../../app/src/lib/wallet/registry.ts) enables one signing combination. The [version definitions](../../packages/protocol/src/profiles.ts) separate the network, envelope and signer revisions. An unknown network selection stops onboarding. The [network checks](../../app/src/lib/lean/network.ts) validate chain ID, genesis, recent head, contract hashes, account runtime and active key before signing. A same-chain hard fork can leave all those values unchanged. This is not a fork detector.
- The [wallet interface](../../app/src/lib/wallet/driver.ts) gives the responsive UI a review with a bound approval operation. The [Daisugi implementation](https://github.com/Qrypt-Foundation/Qrypt/blob/28c689a93ff2d602e0d2e16fe11f279a710749d3/app/src/lib/lean/driver.ts) owns transaction construction, current nonce, proof verification and fee checks. Each account gets an independent vault and unlock session. The [keyring](../../app/src/lib/lean/keys.ts) binds the encrypted record and backup to the revision, chain, genesis, template and verifier. Rotation retains the original public key for address derivation.
- Fresh accounts use storage format v2. There is no conversion of prototype v1 files or Falcon keys. Prior storage is left alone. Falcon is available for demonstrations of sponsorship, USDC, Connect and the extension. Its existing dashboard still uses its own implementation.
- Run `pnpm test:profiles` for the [boundary tests](../../scripts/check-profiles.ts). They pin the Daisugi address and signing hash, reject mismatched network and signature inputs, and reconstruct Hegotá proof bytes using the first valid [Ethereum execution-specs vector](https://github.com/ethereum/execution-specs/blob/58942c65b3/tests/bogota/eip8141_frame_transactions/leansphincs_vectors.json) named second_counter, [copied here](../../scripts/fixtures/hegota-58942c65b3.json). This tests serialization only. Run `pnpm test:lean` for the production web build and [isolated browser lifecycle](../../scripts/e2e-lean.ts).

The [Phase 3 follow-up](hegota-envelope.md) implements the offline encoder, decoder and hash comparisons in gate 2. The remaining live and client checks still apply.

## Next release gates

1. Before enabling a network, pin its [devnet specification](https://notes.ethereum.org/@ethpandaops/hegota-devnet-0), genesis, supported activation window, RPC, explorer, faucet and executable client revisions. Test a same-chain fork boundary and refuse signing outside the supported window. Do not silently downgrade after RPC errors.
2. Implement a separate proof-frame encoder and decoder. Compare its signing digest, proof claims, nonce, fee floor, admission and per-frame receipts with the pinned execution tests. Remeasure gas on that revision. Do not reuse the Daisugi work limit as an Ethereum protocol constant.
3. Add the matching signer, verifier, negative vectors, independent client replay and a new account template. Generate fresh keys. Prove the entire flow with disposable public funds before enabling the driver. The current immutable account can change keys within its own scheme only. There is no same-address algorithm upgrade promise.
4. Phase 2 should add token balances and transfers first, then explicit capabilities for sponsorship, recovery, Connect, extension and swaps. Phase 3 can extend the [migration research](programmable-lean.md) and publish client interoperability fixtures. No user migration work is planned.
