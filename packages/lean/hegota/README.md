# Hegotá leanSPHINCS: offline signer and verifier

This folder holds a TypeScript leanSPHINCS signer and verifier for the Hegotá `LEANSPHINCS_VERIFIER` proof frame. It matches the verifier in Ethereum execution-specs at commit [`58942c65b3f1e13b4fc513d5a0b0ab22455ae252`](https://github.com/ethereum/execution-specs/blob/58942c65b3f1e13b4fc513d5a0b0ab22455ae252/src/ethereum/forks/bogota/vm/protocol_verifiers/leansphincs.py). It runs offline only, in Node and in a browser or Web Worker. It has no RPC, no key storage and no transaction submission. The production wallet does not use it; the browser support exists for a test-only wallet worker.

The parameter set differs from the Daisugi signer in [`../leansphincs.ts`](../leansphincs.ts). A Daisugi key or signature does not work here, and a key or signature from this folder does not work on Daisugi.

| | Hegotá (this folder) | Daisugi (`../leansphincs.ts`) |
|---|---|---|
| Specification | lean-sphincs `e03316d`, `formal/Scheme/Spec.lean` | EthLib `f0e41b61` |
| Hash size | 18 bytes | 16 bytes |
| Layer heights (bottom first) | 5, 5, 18 | 8, 8, 10 |
| FORS | 16 trees of height 10 | 24 trees of height 10 |
| WOTS+C | w = 16, v = 36, T = 340 | w = 4, v = 64, T = 128 |
| Secret derivation | SHAKE256 | Keccak-256 |
| Public key | 36 bytes | 32 bytes |
| Message | 36 bytes | 32 bytes |
| Signature | 5,646 bytes | 7,740 bytes |

## Run

Run these from the repository root:

```sh
# Offline signer and verifier tests
node_modules/.bin/tsx --test packages/lean/hegota/test.ts

# Type check
node_modules/.bin/tsc --ignoreConfig --noEmit --strict --target ES2022 --module ESNext \
  --moduleResolution Bundler --skipLibCheck --allowImportingTsExtensions --resolveJsonModule \
  --types node packages/lean/hegota/*.ts

# Rebuild the fixture. The tests fail if the rebuilt bytes differ from the stored file.
node_modules/.bin/tsx packages/lean/hegota/fixture.ts --write

# Optional independent check with py-lean-pq, the binding execution-specs verifies with.
# This step needs network access to install the pinned wheel.
uv run --no-project --python 3.12 --with py-lean-pq==0.23.0b3 python -I packages/lean/hegota/crosscheck.py
```

## How signing works

The protocol verifier receives `key (32) || msg (32) || pk (36) || signature (5646)`. It checks that `key == keccak256(pk)`. It then verifies the signature over `msg || 0x00000000`, because the scheme signs 36-byte messages.

Qrypt signs the frame transaction's signing hash. That hash is the `sigHash` from [`hegotaHashes`](../../protocol/src/hegota.ts), which replaces each proof with its claim and its length. In that claim the message field is zero, and the verifier resolves zero to the signing hash. The steps are:

1. Put `placeholderFrame(signer)` into the transaction. It holds the real key, a zero message and 5,646 zero bytes.
2. `signHegota(tx, signer)` computes `sigHash` and signs `sigHash || 0x00000000`. It then replaces the placeholder signature with the real one.
3. The signing hash stays the same because the proof length does not change. The transaction identifier changes.

A claim with an explicit nonzero message is signed with `signDigest(signer, message)`.

## Exports

| Export | File | What it does |
|---|---|---|
| `LeanSphincs(seed, profile = "standard")` | `scheme.ts` | Builds a key from a 32-byte seed. Exposes `.publicKey` (36 bytes) and `.sign(message36)`. |
| `verify(pk, message, sig)` | `scheme.ts` | Verifies with `Spec.lean`'s `verify`. Returns `false` for wrong lengths and never throws. |
| `PROFILES`, `SIG_LAYOUT`, `PK_LEN`, `MSG_LEN`, `SIG_LEN`, `SEED_LEN`, `N` | `scheme.ts` | Constants, and field offsets used by the negative tests. |
| `leansphincsVerifier(data)` | `protocol.ts` | Port of `leansphincs_verifier` from execution-specs. |
| `paddedMessage(digest)` | `protocol.ts` | Returns `digest \|\| 0x00000000`. |
| `signDigest(signer, digest)` | `protocol.ts` | Signs a 32-byte digest the way the verifier checks it. |
| `placeholderFrame(signer)`, `signHegota(tx, signer)` | `protocol.ts` | Fills every canonical-digest proof frame for this key. Throws if the transaction has no such frame. |
| `verifyHegota(tx)` | `protocol.ts` | Returns one boolean per proof claim. A claim to any other verifier is `false`. |
| `LEANSPHINCS_VERIFIER`, `PROOF_LEN` | `protocol.ts` | `0x…81a3` (a provisional devnet address) and 5,682. |
| `buildFixture()`, `FIXTURE_SEED` | `fixture.ts` | The deterministic public fixture. Node only (`node:fs`). |
| `shake256(data, length)` | `shake.ts` | One-shot SHAKE256 (FIPS 202) in plain TypeScript. Used for secret derivation. |

`protocol.ts` re-exports everything in `scheme.ts`.

## Fixtures and provenance

- `fixtures/leansphincs-vectors-58942c65b3.json` is a verbatim copy of the six vectors in [`tests/bogota/eip8141_frame_transactions/leansphincs_vectors.json`](https://github.com/ethereum/execution-specs/blob/58942c65b3f1e13b4fc513d5a0b0ab22455ae252/tests/bogota/eip8141_frame_transactions/leansphincs_vectors.json). Its SHA-256 is `867e66f94e83f9dbf0413ddc56688cdb88271f8aa4b9f6db19064f0b1edb62a9` and its git blob is `51b520ce`. Three vectors are valid: a second counter, a nonzero counter, and top leaf `0x3ffff`. Three are invalid: digit sum one too high at layer 0, one too low at layer 2, and root bit 143. The tests run each one through both the scheme verifier and the protocol verifier.
- `fixtures/qrypt-canonical.json` is the public test fixture. Its seed is `keccak256("qrypt/hegota/leansphincs/public-test-fixture/v1")`. Its transaction is the upstream `no-proofs` hash vector with one leanSPHINCS proof frame added in front. The file records the seed, public key, key hash, signing hash, padded message, signature and its SHA-256, the unsigned and signed raw transactions, the witness hash and the transaction hash. **The seed is public, so this key must never hold value.**
- Scheme source: [ethereum/lean-sphincs `e03316dff00781c6e11a9ddaba15d3f6b63a87d5`](https://github.com/ethereum/lean-sphincs/tree/e03316dff00781c6e11a9ddaba15d3f6b63a87d5) (Apache-2.0 / MIT). `scheme.ts` follows `formal/Scheme/Spec.lean` one definition at a time, and was written from that file. Execution-specs pins the same commit and the same `evm/sphincs.py` blob (`4e2e7720`).
- Agreement with upstream code, checked on 13 December 2026:
  - For seed `0^32` and message `00..23`, the reference script `evm/sphincs.py` produces public key `bfa620a5…7b29` and a signature with SHA-256 `a61a5f1f…a87b`. The tests pin both values.
  - With `py-lean-pq==0.23.0b3`, `crosscheck.py` shows four things. The binding accepts this fixture's signature. It rejects a flipped bit and a nonzero pad. `SphincsSecretKey.from_seed` derives the same public key from the published seed and signs the same bytes. It agrees with all six vectors.

## Constraints

- This is a test signer. It gives no constant-time guarantee and does not count signatures. The caller must stay under the profile limit: 340,000 signatures for `standard`. Key generation takes about 2 s, and each signature about 0.3 s.
- The `automated` profile (b = 18) is implemented but has not been tested. Its key generation builds 2^18 top leaves, about 256 times the work of `standard`.
- `scheme.ts`, `protocol.ts` and `shake.ts` use no Node built-ins: SHAKE256 comes from `shake.ts` and Keccak-256 from viem, as in `../bytes.ts`. Their import graph is `viem` plus relative files, so a bundler can load `protocol.ts` into a Web Worker. `fixture.ts`, `test.ts` and `browser-check.ts` are Node only.
- `shake.ts` is a one-shot sponge for test use. It is not constant time, does not stream, and does not wipe its state. It runs slower than `node:crypto`'s native SHAKE256, but secret derivation is a small share of the work next to viem's Keccak-256. The timings above still hold with it (measured in Node 24).
- `LeanSphincs` keeps the seed and its derived secrets in memory for the object's lifetime, with no way to wipe them. A worker that uses it should be short-lived. The signer is synchronous: key generation blocks the worker's thread for about 2 s, so run it off the main thread.
- Three tests guard browser support. One checks `shake256` against a FIPS 202 vector and against `node:crypto` across block boundaries. One walks the import graph from `protocol.ts` and fails on any import other than `viem` or a relative file, or any use of `Buffer`, `require`, `process` or `__dirname`. One runs `browser-check.ts` in a child process that deletes `Buffer`, `require`, `global` and `setImmediate` before any key generation, signing or verification. It then compares the seed-`0^32` public key and signature hash and the full fixture signature, byte for byte. The tsx loader needs `Buffer` to load modules, so that process removes the globals after loading, not before. This is a Node stand-in, not a run in a real browser.
- The code follows the draft EIP-8141 as written at execution-specs `58942c65b3`. The verifier address `0x81a3` is provisional. Gas, admission rules and fork activation are out of scope.
