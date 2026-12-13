# Daisugi spike, 2026-12-13

Throwaway. Nothing here is wired into the app.

## Result

A Falcon-512 signed EIP-8141 frame transaction was admitted by the Daisugi public mempool and included on chain.

| tx | block | VERIFY limit | VERIFY used | tx gas |
|---|---|---|---|---|
| `0x78971ba2e78167e4a1f4e7840cf3207bf499c44b8b7f306c14890a85d3994b46` | 174991 | 450,000 | 294,596 | 327,302 |
| `0x062a89160ca708f488833d319a4d4014cdda3efe7096ca2f9ecd8f898bf055e2` | 174993 | 310,000 | 294,689 | 327,395 |
| `0x1a63d329982246b6865c9786b3d6e6873f6e2e7bf316816d438abb591e190082` | 174994 | 450,000 | 294,782 | 327,488 |

A tampered signature was refused at admission ("validation prefix frame reverted").

Chain id 701563864. Account `0xcCdee86ba90Dd537d4123390054929dDC5d16924`. Verifier `0xDbe995d820f3cbA4ec742D51BA610Cc45A0edfaA`. Deployer EOA `0xe73B704beD7a4D4a58A35f6A18A51Ee89fb51017` (throwaway, key in `.qpay/daisugi-deployer.key`).

## What it took

- **Mempool cap.** Daisugi nodes run `--TxPool.FrameTxMaxVerifyGas=500000`. The cap counts declared VERIFY execution limits plus signature cost (100 for ARBITRARY). The NIST verifier (590k to 640k) does not fit.
- **Where Falcon gas goes.** s2 norm 12k, NTT product 158k, SHAKE256 hash-to-point plus s1 norm 478k (`contracts/falcon/test/SpikeProfile.t.sol`).
- **Fix.** The SHAKE256 hash-to-point is replaced with a keccak-CTR stream, the same one as ZKNOX `hashToPointEVM`. The signer is noble falcon with `HashToPoint` patched (`noble-falcon-keccak-h2p.patch`), and the verifier is `SpikeEvmFalconVerifier` in `contracts/falcon/test/SpikeEvmFalcon.t.sol`. That brings a verify to about 295k. This is no longer NIST FN-DSA hash-to-point.
- **Account.** It is raw Yul (`account.template.yul`): frame opcodes go through `verbatim`, the NTT public key sits in the account's own code (CODECOPY), and the verifier address is a PUSH20. It needs no helper contracts and no SLOAD.
- **Wire format at Nethermind `af50ed1917`.** `0x06 || rlp([chainId, nonceKeys, nonce, sender, frames, signatures, [maxFeeTotalWei, maxPriorityFeePerGas], blobHashes])`. `nonceKeys` must be present: `[]` selects the account nonce, and leaving it out is refused as "legacy nonce is not allowed". A frame is `[mode, flags, target, [exec, state], value, data]`. A signature is `[scheme, signer, msg, bytes]`. The signature hash replaces each empty-msg entry's bytes with its length.
- **Gas.** State gas reads 0 on Daisugi, so code deposit is paid as execution gas at 200 per byte. The verifier deploy used about 3.3M.

## Next steps

These are needed before Qrypt can run on Daisugi:

- The USDC paymaster: it needs a non-canonical paymaster on Daisugi, which allows one pending tx per paymaster.
- MockUSDC and Uniswap, which also need Permit2, because Daisugi has no Permit2.
- Moving the app's frametx package to this format.

Upstream EIP-8141 has already moved on to PROOF frames, with HASCLAIM now at 0xb4. A Hegotá devnet will need another port.
