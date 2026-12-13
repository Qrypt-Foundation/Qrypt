# Daisugi key rotation · 13 December 2026

After the [initial payments](phase-2-live.md), the built web wallet restored the original backup, generated a replacement, saved the encrypted file and reopened it before signing. The [rotation transaction at block 180340](https://explorer.daisugi.fyi/tx/0xbaa3d335a843def56a91d44aab23514f5273f6157487707afd99d384bc6670b8) used 324,170 gas. The account paid 324,172,269,190 wei. Both frames succeeded. Nonce advanced from 5 to 6 and the same 512-byte runtime remained at the original address.

## Reproduce the key change

Run `pnpm test:lean:receipts`. The [verifier](../../scripts/verify-lean-receipts.ts) checks the self-call, KeyRotated event, runtime, payer, fees and token balance. It replays [two public signatures](../../scripts/fixtures/daisugi-rotation.json) over the wallet's fixed [self-check challenge](../../app/src/lib/lean/network.ts) using historical eth_call on the deployed account. Each proof is 7,740 bytes. No signing key or backup is required.

| ERC-1271 response | Before, block 180339 | After, block 180340 |
| --- | --- | --- |
| Original key | Accepted | Rejected |
| Replacement key | Rejected | Accepted |

Both signatures were created through the browser. Only historical state changes between calls for a given signature. No stale payment was submitted. The [account](../../spikes/first-payment/custom/LeanAccount.yul) uses the same current key for app signatures and frame validation. The browser checks possession of the next key locally. The contract itself accepts a self-authorized nonzero replacement without demanding that proof. Rotation requires access to the current key and cannot recover a lost sole key.
