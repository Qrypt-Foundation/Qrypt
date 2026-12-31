# Hegotá leanSPHINCS: signer and verifier

This folder holds the TypeScript leanSPHINCS signer and verifier for the Hegotá `LEANSPHINCS_VERIFIER` (`0x81a3`). It implements the 160-bit parameter set of [ethereum/lean-sphincs `27c690a43`](https://github.com/ethereum/lean-sphincs/tree/27c690a43fef4df2077002ab50bbbd0fd5c79f49), the commit that EIP-8141 pins at [`19ca3abf`](https://github.com/ethereum/EIPs/blob/19ca3abf6cd6c1ded15cc53ac2dfc9f414987ab0/EIPS/eip-8141.md), the version hegota-devnet-1 runs. The Qrypt wallet signs with it in a Web Worker through `app/src/lib/hegota/signer-core.ts`. It runs in Node, in a browser and in a Web Worker. It has no RPC, no key storage and no transaction submission.

The folder signs and verifies 40-byte messages only. Building the proof frame's claim, computing the transaction's signing hash and resolving a zero message to it belong to [`packages/protocol`](../../protocol/src/hegota.ts).

The parameter set differs from the devnet-0 set and from the Daisugi signer in [`../leansphincs.ts`](../leansphincs.ts). A key or signature from one set does not work with another.

| | Hegotá devnet-1 (this folder) | Hegotá devnet-0 (retired) | Daisugi (`../leansphincs.ts`) |
|---|---|---|---|
| Specification | lean-sphincs `27c690a`, `formal/Scheme/Spec.lean` | lean-sphincs `e03316d` | EthLib `f0e41b61` |
| Context | `leanSPHINCS:160-v1` | `leanSPHINCS:n18:h5.5.18:k16a10w16v36T340` | |
| Hash size | 20 bytes | 18 bytes | 16 bytes |
| Layer heights (bottom first) | 5, 5, 20 | 5, 5, 18 | 8, 8, 10 |
| FORS | 17 trees of height 10 | 16 trees of height 10 | 24 trees of height 10 |
| WOTS+C | w = 16, v = 40, T = 375 | w = 16, v = 36, T = 340 | w = 4, v = 64, T = 128 |
| Secret derivation | SHAKE256 | SHAKE256 | Keccak-256 |
| Public key | 40 bytes (`PK.seed` and `PK.root`) | 36 bytes | 32 bytes |
| Message | 40 bytes, signed as given | 36 bytes (32-byte digest and 4 zero bytes) | 32 bytes |
| Signature | 6,772 bytes | 5,646 bytes | 7,740 bytes |
| Signing limit, standard profile | 130,687 | 340,000 | |
| Signing limit, automated profile | 33,981,680 | 32,610,000 | |

## Run

Run these from the repository root:

```sh
# Offline signer and verifier tests
pnpm test:hegota

# Type check
node_modules/.bin/tsc --ignoreConfig --noEmit --strict --target ES2022 --module ESNext \
  --moduleResolution Bundler --skipLibCheck --allowImportingTsExtensions --resolveJsonModule \
  --types node packages/lean/hegota/*.ts

# Rebuild the embedded WebAssembly module. The tests fail if the rebuilt bytes differ from the stored ones.
node_modules/.bin/tsx packages/lean/hegota/keccak.gen.ts --write

# Rebuild the fixture. The tests fail if the rebuilt bytes differ from the stored file.
node_modules/.bin/tsx packages/lean/hegota/fixture.ts --write

# Optional independent check with py-lean-pq 0.25.0, the leanVM bindings-v0.25.0 build that devnet-1 clients run.
# This step needs network access to install the wheel.
uv run --no-project --python 3.12 --with py-lean-pq==0.25.0 python -I packages/lean/hegota/crosscheck.py
```

## How signing works

1. The wallet derives a 32-byte seed S for the key. It then calls `new LeanSphincs(S, profile)`. The profile (`standard` or `automated`) is a keygen input. It is not part of the seed derivation, and it changes the public key.
2. The caller computes the 40-byte message: the transaction's 40-byte signing hash, or an explicit claim message.
3. `signDigest(signer, message)` signs those 40 bytes directly, with no padding and no further hashing.
4. The protocol verifier receives the resolved claim followed by the signature: `0x28 || 0x28 || pk (40) || msg (40) || signature (6772)`, 6,854 bytes. `leansphincsVerifier(input)` checks both length bytes and the input length, then runs `verify(pk, msg, signature)`.

## The WebAssembly hashes

A key and a signature take about 714,000 Keccak-f permutations. viem's need 3.5 µs each. The module in `keccak.wasm.ts` needs 0.13 µs.

| File | What it holds |
|---|---|
| `scheme.ts` | The whole scheme and the verifier, on viem's Keccak-256 and `shake.ts`. The reference. |
| `keccak.gen.ts` | Writes the module, instruction by instruction, with no toolchain. Read this to audit it. |
| `keccak.wasm.ts` | The generated module, in base64. It imports nothing. |
| `wasm.ts` | `WasmHashes`: Keccak-256, SHAKE256 and the hash chain on that module, in place of the three in `scheme.ts`'s `Hashes`. |
| `signer.ts` | `LeanSphincs` as callers get it: `scheme.ts`'s signer on `WasmHashes`, with the checks and the fallback. |

- **Independence.** `verify` never uses WebAssembly. Every signature must pass it, on viem's Keccak, before `sign` returns it.
- **Public keys.** The first leaf is computed both ways before key generation, and the last one after it. This catches a module that computes wrongly. Every key is also generated twice, which catches a one-off fault in any leaf. Without that, a wallet could show an address that nobody can spend from.
- **One-off faults in a signature.** `verify` does not catch them all. A fault in a leaf that the signature does not open changes the root above it, and the signature is still valid. But then a one-time key has signed two different values, which helps a forger (Castelnovi, Martinelli and Prest, "Grafting Trees", 2018). So every signature is made twice, and the bytes must be the same.
- **Fallback.** If WebAssembly is missing or blocked, or a check fails, `scheme.ts` generates the key again and signs, with a `console.warn`. The key does not go back to WebAssembly.
- **Signing limit.** One call to `sign` returns at most one signature. A signature that fails the check is dropped. Signing is deterministic, so the fallback gives the bytes a correct first try would have given.
- **Content Security Policy.** A page with a `script-src` policy needs `'wasm-unsafe-eval'`. The extension's manifest has it. Without it, the fallback signs.

## Exports

`protocol.ts` is the entry point. It re-exports the scheme.

| Export | File | What it does |
|---|---|---|
| `new LeanSphincs(seed, profile = "standard")` | `signer.ts` | Builds a key from a 32-byte seed. Exposes `.publicKey` (40 bytes), `.profile` and `.sign(message40)`. `sign` throws `RangeError` for any other message length. |
| `verify(pk, message, sig)` | `scheme.ts` | `Spec.lean`'s `verify`. Returns `false` for wrong lengths and never throws. |
| `PROFILES`, `STANDARD_SIGNING_LIMIT`, `AUTOMATED_SIGNING_LIMIT`, `Profile` | `scheme.ts` | Profile pruning depth `b` and signing limit: standard `b = 10`, 130,687 requests; automated `b = 20`, 33,981,680 requests. |
| `PK_LEN`, `MSG_LEN`, `SIG_LEN`, `SEED_LEN`, `N`, `SIG_LAYOUT` | `scheme.ts` | 40, 40, 6,772, 32 and 20, and the signature's field offsets for negative tests. |
| `leansphincsVerifier(input)` | `protocol.ts` | `leansphincs_verifier` from EIP-8141. |
| `signDigest(signer, message)` | `protocol.ts` | Signs a 40-byte hex message as the verifier checks it. |
| `LEANSPHINCS_VERIFIER`, `VERIFIER_INPUT_LEN` | `protocol.ts` | `0x…81a3` (a provisional devnet address) and 6,854. |
| `buildFixture()`, `FIXTURE_SEED` | `fixture.ts` | The deterministic public fixture. Node only (`node:fs`). |
| `shake256(data, length)` | `shake.ts` | One-shot SHAKE256 (FIPS 202) in plain TypeScript. Used for secret derivation. |

## Fixtures and provenance

- `fixtures/leansphincs-vectors-27c690a43.json` holds 19 of the 37 cases in lean-sphincs `evm/test/LeanSphincs.t.sol` at `27c690a43` (git blob `a017bcc1`), which `evm/gen.py` generates from `evm/sphincs.py`. The 10 valid cases are: two messages for each of the standard keys of seeds `0x09^32` and `0x07^32`, a second counter, counter `fedcc9c1`, and top leaves `fffff`, `aa555`, `55aaa` and `80000`. The 9 invalid cases are a digit sum one below and one above the target at each layer, and root bits 0, 82 and 159. The tests run each one through `verify` and `leansphincsVerifier`. They also regenerate the keys of seeds `0x09^32` and `0x07^32` and re-sign three of the messages, byte for byte.
- [`scripts/fixtures/eip-8141-19ca3abf/mixed-signatures.json`](../../../scripts/fixtures/eip-8141-19ca3abf/mixed-signatures.json) is a verbatim copy of `assets/eip-8141/mixed-signatures.json` at EIPs `19ca3abf` (git blob `85dfea4b`). Its leanSPHINCS proof frame uses the standard key of seed `0^32`. The tests check that the frame carries 40 zero bytes for `msg` and that the resolved claim matches `resolvedClaims[1]`. They also check that the verifier accepts the resolved claim and proof, and that this signer signs `wideSigHash` to the same signature.
- `fixtures/qrypt-public-key.json` is the public test fixture. Its seed is `keccak256("qrypt/hegota/leansphincs/public-test-fixture/v1")`. The key signs the mixed-signature vector's `wideSigHash`. The file records the seed, public key, message, signature and its SHA-256, and the verifier input. **The seed is public, so this key must never hold value.**
- Key derivation: the lean-sphincs #117 vector (`wallet/key-derivation.md`) gives seed S `ad907646…9b31`. With the standard profile, it must give public key `356e0363…3004`. The tests pin that value.
- Agreement with upstream code, checked on 19 December 2026:
  - For seed `0^32` and message `00..27`, the reference script `evm/sphincs.py` produces public key `7738fcd7…80c2` and a signature with SHA-256 `0f351146…49f7`. The tests pin both values. The script also derives the #117 public key.
  - With `py-lean-pq==0.25.0`, `crosscheck.py` shows five things:
    - The binding accepts this fixture's signature.
    - It rejects a flipped bit, and it rejects the 32-byte prefix padded with zeros.
    - `SphincsSecretKey.from_seed` derives the same public key from the published seed and signs the same bytes.
    - It derives the #117 public key.
    - It agrees with all 19 vectors.
- `scheme.ts` follows `formal/Scheme/Spec.lean` one definition at a time. No change to `formal/Scheme/` between `27c690a43` and lean-sphincs `8cc0d7605` (18 December) alters the scheme.

## Constraints

- The signer gives no constant-time guarantee and does not count signatures. The caller must count every signing request, including repeats and failures, and stay under the profile limit. Import the limit from `STANDARD_SIGNING_LIMIT` or `PROFILES` rather than repeating the number.
- Measured in Chromium's Web Worker on a busy Apple M4 (31 December 2026, median of 7, alternating): a key and a signature, each made once, and their checks took 289 ms, against 5,528 ms without WebAssembly. With both made twice, a less busy M4 takes about 265 ms, against 2.8 s without WebAssembly.
- The tests run the `automated` profile (b = 20) over a smaller tree only. Its key generation builds 2^20 top leaves, about 1,024 times the work of `standard`, so it is impractical in a browser.
- `scheme.ts`, `signer.ts`, `wasm.ts`, `protocol.ts` and `shake.ts` use no Node built-ins, no `fetch` and no top-level `await`. Their import graph is `viem` plus relative files, and it contains no transaction code. A bundler can therefore load `protocol.ts` into a Web Worker. `keccak.gen.ts`, `fixture.ts`, `browser-check.ts` and the tests are Node only.
- `shake.ts` is a one-shot sponge. It is not constant time, does not stream, and does not wipe its state.
- `LeanSphincs` keeps two copies of the seed, and the secrets derived from it, in memory for the object's lifetime, with no way to wipe them. A worker that uses it should be short-lived. The one WebAssembly memory page is zeroed after every key generation and signature, also after an error. The hash outputs copied out of it, the engine's registers and stack, and everything `scheme.ts` allocates are not.
- The signer is synchronous. In the fallback, key generation blocks its thread for about 2.4 s, so run it off the main thread.
- Three tests guard browser support:
  - One checks `shake256` against a FIPS 202 vector, and against `node:crypto` across block boundaries.
  - One walks the import graph from `protocol.ts`. It fails on any import other than `viem` or a relative file, and on any use of `Buffer`, `require`, `process` or `__dirname`.
  - One runs `browser-check.ts` in a child process that deletes `Buffer`, `require`, `global` and `setImmediate` before any key generation, signing or verification. The process then compares the seed-`0^32` key and signature hash, and the full fixture signature, byte for byte. The tsx loader needs `Buffer` to load modules, so the process removes the globals after loading, not before. This is a Node stand-in, not a run in a real browser.
- The verifier follows EIP-8141 at `19ca3abf`. The address `0x81a3` is provisional. Gas, admission rules and fork activation are out of scope. The pinned scheme is under audit, and its parameters may change before activation.
