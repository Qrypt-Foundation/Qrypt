# Custom leanSPHINCS account (experimental)

A small Yul smart account for EIP-8141 frame transactions on the Daisugi opcode set. It checks leanSPHINCS signatures (EthLib profile, 32-byte key, 7740-byte signature) through the already deployed, pinned verifier at `0x6965c62ad830067492f1b5528aaef376a4ac4f76`. It supports:

- **First spend.** The account can be deployed and make its first payment in a single transaction: a CREATE2 frame, then VERIFY, then SENDER.
- **ERC-1271.** `isValidSignature`, with a domain-separated digest.
- **Self-only key rotation.** `rotateKey(bytes32)` replaces the key. Only the account itself can call it, from a SENDER frame that the current key signed.

This is test material only. Nothing here has had a security review, and no production code imports it.

| File | Purpose |
| --- | --- |
| [LeanAccount.yul](LeanAccount.yul) | Account template. `__VERIFIER__` and `__ERC1271_TAG__` are filled in by the generator. |
| [generate.ts](generate.ts) | Compiles the account with solc 0.8.30 and writes the `QRYPT_CASE` JSON for [QryptFirstPayment.cs](../nethermind/QryptFirstPayment.cs) to stdout. A one-line summary goes to stderr. |
| [check.ts](check.ts) | Optional pure-EVM checks on a throwaway local anvil. Covers deployment, the runtime hash, ERC-1271, rotation and gas headroom. |

## Run

From the repository root, run `./spikes/first-payment/run.sh --experiments` with the [suite prerequisites](../README.md). To inspect individual fixtures from `spikes/first-payment`, set SOLC to native solc 0.8.30.

```sh
work=$(mktemp -d)
../../node_modules/.bin/tsx custom/generate.ts nethermind/historical.json > "$work/custom.json"
../../node_modules/.bin/tsx custom/check.ts "$work/custom.json"   # optional, needs anvil
```

The output is deterministic: two runs are byte-identical. The test keys come from `keccak256("qrypt-custom-lean-old-test-only")` and `keccak256("qrypt-custom-lean-new-test-only")`. **They are public, so never fund the sender** (`0x490408b0a685A665247a49792f8C981F21f702F8`).

## Case contents

The case uses the lifecycle from [lifecycle.ts](../nethermind/lifecycle.ts): `wrong-chain`, `altered-payment`, `first`, `replay`, `repeat`, plus the `predeployed` set (`outside-create`, `stale-first`, `rebuilt`, `repeat`). In front of those it adds rejections at the first spend: another valid key, a signature one byte short, and single-bit tampering in the randomizer, FORS and each hypertree layer (counter, chain values, path). After them it adds:

| Step | Nonce | Expect |
| --- | --- | --- |
| `custom-rotation` | 3 | `rotate`. SENDER frame calls `rotateKey(newKey)` on the account. |
| `custom-old-key` | 4 | `reject`. The old key no longer validates. |
| `custom-new-key` | 4 | `send`. The new key pays. |

Other top-level fields:

- `oldProof` and `newProof` are `isValidSignature` calldata. After `first`, the old proof returns `1626BA7E` and the new one returns `FFFFFFFF`. After `rotate` the results swap.
- `runtimeHash` is keccak256 of the deployed code. Rotation never changes the code, so the hash holds for every step.
- `probes` holds three verifier calls that run before any step. They confirm that the off-chain ERC-1271 digest matches what the account sends to the verifier.
- `account` is informational, and the harness ignores it.

## Design decisions

- **Inline code, key in the code tail.** The initcode is `INIT || pk`, the CREATE2 salt is 0, and the deployer is the standard deterministic deployer `0x4e59…956C`. The address therefore commits to the key and the code. Anyone can publish the creation data first (`outside-create`), and the result is the same account. No additional implementation contract or wallet factory has to exist beforehand, unlike the historical proxy account. The cost is a 512-byte account instead of a 77-byte proxy, which is about 135k gas of creation once.
- **The key lives in code until it is rotated.** `currentKey()` reads `sload(0)`, falling back to the last 32 bytes of the code. A 32-byte leanSPHINCS key fits in one slot, so there is no witness or commitment scheme as in the Falcon account.
- **VERIFY path.** The frame data must be empty. Signature 0 must be exactly 7740 bytes, read with SIGPARAM and copied with SIGDATACOPY. The message is the canonical sig hash (TXPARAM 8). The verifier call is a STATICCALL to a PUSH20 address. APPROVE uses exactly the scope that the frame flags allow, as in the compact Falcon account.
- **Domain-separated ERC-1271.** The account verifies `keccak256(abi.encode(TAG, chainid, address(this), hash))` with `TAG = keccak256("QryptLeanAccount.isValidSignature.v1")`, not the raw `hash`. A raw-hash scheme would let a dapp get a "message" signed that is really a frame-transaction sig hash. It would also let one proof validate on every account that shares a key. Off-chain signers have to apply the same wrapping. Malformed input, the wrong length, a bad signature and verifier OOG all return `0xffffffff`. They never revert.
- **Rotation is self-only.** It requires `caller == address()`, exactly 36 bytes of calldata, no value and a nonzero key. It emits `KeyRotated(bytes32 indexed previous, bytes32 indexed next)`. Its authority is the current key's signature over the transaction that contains the SENDER frame.
- **Views.** `publicKey()` returns the current key and `verifier()` returns the verifier address. Any other selector reverts, and plain value transfers (empty calldata) succeed.
- **Pinned build.** The generator asserts the initcode hash (`0x3bcef299…c569`), the verifier code hash (`0xcb1899cf…7aa9`) and the deployer runtime hash. If the template, tag, verifier or compiler settings change, every address moves.

## Measured locally (anvil, cancun, not Nethermind)

| Path | Gas | Frame limit |
| --- | --- | --- |
| CREATE2 deploy via the deployer | ≈134.8k | 152.4k (`50k + 200 × 512`) |
| Verifier execution, first-spend signature | 76.8k | VERIFY 120k |
| `isValidSignature` execution | ≈84.7k | none, harness uses 1M |
| `rotateKey` transaction, whole transaction | 45.4k | SENDER 80k |

The declared first-spend validation work is the create frame plus the VERIFY frame plus 100: 272,500, below the 500k cap. Repeat spends declare 120,100. The VERIFY frame also pays for SIGDATACOPY of 7740 bytes, about 8 KB of memory and the cold verifier call. None of that is in the 76.8k. The historical lean account spent 84.2k in a comparable VERIFY frame. Nethermind has the final numbers.

## Limits

- The pinned Nethermind test passed all four scenarios. First payment used 137,439 creation gas and 83,514 verification gas. Rotation used 21,977 execution gas in the final frame. No public transaction used this custom account.
- Rotation does not prove the new key is held. A typo, or a key the user does not control, bricks the account. One possible hardening is `rotateKey(bytes32, bytes proof)`, with the new key signing a rotation message. That costs about 85k more gas.
- There is no recovery, guardian, timelock or multi-key support. Losing the current key loses the funds.
- leanSPHINCS is stateless and hash-based, with a limit of 2^30 signatures per key. The test signer is not constant-time and does not count signatures.
- ERC-1271 integrators have to know about the tag wrapping. The raw-hash ERC-1271 that standard tooling expects fails by design.
- Only signature index 0 is read. The scheme and `msg` fields are not checked: a non-null `msg` puts the signature bytes into the sig hash, so the signature cannot validate.
- The account accepts only the pinned verifier. Moving to a different verifier means a new account.
