# Phase 2 public Daisugi checks · 13 December 2026

Run `pnpm test:lean:live` from the repository root. The [check](../../scripts/check-lean-live.ts) uses a disposable in-memory signer and read-only calls to the [public RPC](https://daisugi.fyi/rpc). It needs no wallet files or Qrypt operator. The head must be fresh. The script pins calls to one block and checks its hash again at the end.

## Public wallet run

Run `pnpm test:lean:receipts` from the repository root. The [read-only verifier](../../scripts/verify-lean-receipts.ts) requires historical Daisugi state. It checks the network, canonical receipts, individual frames, wallet code and nonce, payer, fees, recipient balances and USDC deltas. The initial key reproduces the wallet address. A devnet reset or pruned history may prevent replay.

The built Chromium wallet restored the same encrypted backup in fresh contexts. Only the local app bundle and direct Daisugi RPC were allowed. The Qrypt operator and sponsor were unreachable from the test browser. The user completed the faucet challenge. All amounts are devnet assets.

| Block and receipt | Observed outcome | Frames passed | Gas used |
| --- | --- | ---: | ---: |
| [180302](https://explorer.daisugi.fyi/tx/0x99b5c54aab9780f2da431771dafffbe3ead13b86bc0685689255ea9aab4c8d03) | 6 ETH from faucet, empty code and nonce zero | — | — |
| [180308](https://explorer.daisugi.fyi/tx/0xbfb794336dc92c521ed221dc0a4ba984b47dd8b2ffe22abd1914193f647c0435) | Activation and 0.001 ETH payment, nonce 0 → 2 | 3 | 371,698 |
| [180317](https://explorer.daisugi.fyi/tx/0x7b9647a3a8c6942b17d4faeb96269c5d9546763a6ebe4930d81dd664fa1a0b65) | Restored wallet sent 0.0001 ETH, nonce 2 → 3 | 2 | 322,730 |
| [180319](https://explorer.daisugi.fyi/tx/0x231abcf09bc69918f57f243cf3bdb338bb9848f7c5ca33a9479cda02d4fe5b5a) | 0.001 ETH → 3.015733 USDC | 2 | 336,560 |
| [180321](https://explorer.daisugi.fyi/tx/0x026c98728bcc5fae56a38ad0ea279b0dfb3ba39afec4a52172df4ff2359a50bf) | 0.1 USDC → 0.000032971457739742 ETH via Permit2 | 4 | 341,550 |

The first payment was included while the browser still displayed pending. The public endpoint rejects eth_getStorageAt. The [wallet](../../app/src/lib/lean/network.ts) now checks the pinned runtime and calls publicKey() at the same block as the nonce and balance. The [account getter](../../spikes/first-payment/custom/LeanAccount.yul) resolves the original or rotated key. After rebuilding, a fresh restore succeeded and the UI confirmed subsequent transactions. The browser also verified an ERC-1271 proof through the deployed account before the first swap. That read-only check has no receipt.

The wallet paid all four fees. Both ETH payments went to the earlier disposable lean account. The public receipts establish execution and payment. Operator isolation and restoration are browser observations. Later runs covered [batch rollback](atomic-rollback.md) and [sponsored inclusion](lean-sponsorship.md). Hardware passkey sync remains open. See [Phase 2 scope](phase-2.md).

## Earlier simulation at block 180296

Block hash `0x018363d5c6e00499cb238041381a036bdf6c42575f2b833de64033d03fbd775e`. Quotes and balances will change.

- Chain ID, genesis, deterministic deployer and verifier matched the [Daisugi profile](../../packages/protocol/src/profiles.ts).
- The [wallet builder](../../app/src/lib/lean/account.ts) produced a first-payment digest. The bundled WASM signature passed local verification. Simulating just the deployment frame returned the predicted address and left no code behind.
- The deployed leanSPHINCS verifier accepted a signature over a wrapped application digest and rejected a one-bit change. The public RPC refused state overrides, so this exercises the verifier directly. The later browser run above checked ERC-1271 after activation.
- The [swap implementation](../../app/src/lib/swap.ts) quoted 3.015733 test USDC for 0.001 test ETH. A router call with a 3.000654 minimum succeeded in simulation. Doubling the quote as the minimum reverted. The caller was the [historical funded address](live-payments.md) supplied as an eth_call parameter. No key was loaded. This checks router behavior, leaving frame execution, balance changes and multi-call rollback unproven.
