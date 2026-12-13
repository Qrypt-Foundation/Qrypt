# 13 · Two incompatible leanSPHINCS profiles

[Research index](README.md) · 13 December 2026 · Local verifier experiment

**A wallet cannot upgrade the Daisugi signer by replacing its library.** We ran two real verifier contracts side by side in Foundry. Each accepted its own known answer. Each rejected the other contract's calldata. Even after re-encoding the call for the target verifier, the other profile's signature failed.

| Property | Daisugi devnet-0 | Ethereum reference at a6d1db60 |
|---|---|---|
| Evidence | [Pinned EthLib fixtures](https://github.com/ethereum/EthLib/tree/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/tests/cryptography/sphincs) and [deployed verifier snapshot](../../spikes/first-payment/nethermind/historical.ts) | [Parameters](https://github.com/ethereum/lean-sphincs/blob/a6d1db60a25539857124079b45ddc0c08d9fca65/README.md) and [Solidity verifier](https://github.com/ethereum/lean-sphincs/blob/a6d1db60a25539857124079b45ddc0c08d9fca65/evm/src/LeanSphincs.sol) |
| Public key / message | 32 / 32 bytes | 36 / 36 bytes |
| Signature | 7,740 bytes | 5,646 bytes |
| Verifier arguments | One word each for key and digest, then dynamic signature | Two padded words for key, two words for message and dynamic signature |
| Wrong signature length | Revert with length error | Return false |

## How to reproduce

Run `node spikes/first-payment/compatibility/check.mjs` from the repository root with workspace dependencies, curl and Forge. The [test](../../spikes/first-payment/compatibility/check.mjs) downloads three checksum-pinned files to a temporary directory, uses solc 0.8.39 and runs locally. No chain calls or credentials. It loads the recorded Daisugi runtime by hash and one valid vector per profile. The cross-signature test retains each target's own key and message and swaps only the signature. This diagnoses interface incompatibility. It does not measure security or establish a safe translation.

The six assertions passed. We also ran the [reference Foundry suite](https://github.com/ethereum/lean-sphincs/blob/a6d1db60a25539857124079b45ddc0c08d9fca65/evm/test/LeanSphincs.t.sol) separately, with 36 tests passing. No new-profile contract was deployed publicly.

## Product implications

- Keep an immutable identifier per signer profile. Persist the original factory, salt, initcode hash and address separately from the active signer, verifier code hash and key version. Restoring only the latest key can derive the wrong address after a rotation.
- The newer verifier needs a specified 36-byte message construction. An Ethereum transaction digest is 32 bytes. Define and review a domain-separated mapping before claiming wallet support. An ordinary key rotation on a fixed verifier cannot change this ABI.
- A safe transition needs old-key authorization and evidence that the new key can sign for this account, chain and proposed configuration. First test old and new app signatures against the unchanged address, then test payments and recovery on a fresh device. This is a proposal for an account designed to support that transition. Our [previously deployed test accounts](live-payments.md) have no general verifier substitution mechanism.
- The [upstream security model](https://github.com/ethereum/lean-sphincs/blob/a6d1db60a25539857124079b45ddc0c08d9fca65/formal/SECURITYMODEL.md) and request limits apply to that pinned reference. Its authors warn against production use while under audit. Do not copy its bounds, gas results or security claims to Daisugi. Measure signing latency separately for each profile.
