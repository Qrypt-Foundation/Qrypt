# 12 · Both first payments landed on Daisugi

[Research index](README.md) · [Browser recovery](browser-restore.md) · [Local experiments](feasibility.md) · 13 December 2026

**Both fresh accounts deployed and paid for their own first transfer in one public transaction each.** The user completed the public faucet session. The test harness restored encrypted backups in offline Chromium, signed there and submitted via Node to the public Daisugi RPC. No Qrypt sponsor, onboarding service or relayer participated. We did not take Qrypt infrastructure offline globally.

## Evidence

- [Block 179088 · funding](https://explorer.daisugi.fyi/tx/0x0a5417d58e57db7bc6f8e3057b597c7cf5a8dedbfea910de7d10f5e53030969b) credited 3 test ETH to leanSPHINCS. The account had no code and nonce zero before and after the transfer. The user report establishes the faucet context.
- [Block 179093 · leanSPHINCS](https://explorer.daisugi.fyi/tx/0x5a5c0a8311d1f48fec37621ae02a6b9d52cf19979ebd3e0a4b05408022e1f5ad) delivered 0.01 test ETH to the undeployed standalone Falcon address. Gas used was 324,965 and the fee was 324,967,274,755 wei. The sender went from zero code and nonce 0 to 77 bytes and nonce 2.
- [Block 179095 · standalone Falcon](https://explorer.daisugi.fyi/tx/0x1c83da3282ace1b54dc81da0b51a4b1c0c4fa4047fb003000131ab17074f622e) returned 0.001 test ETH to leanSPHINCS. Gas used was 506,483 and the fee was 506,486,545,381 wei. The sender went from zero code and nonce 0 to 562 bytes and nonce 2. The declared validation work was 495,100. The 500,000 ceiling applies to that work, separately from the total receipt gas.

Both type 6 receipts show three successful frames and the sender as payer. Sender reductions matched payment plus fee and recipient increases matched payment exactly. At block 179096, lean held 2.990999675032725245 and Falcon held 0.008999493513454619 test ETH.

## Reproduce without a wallet

From the repository root after installing workspace dependencies, run the [public verifier](../../spikes/first-payment/live/verify-public.ts).

```sh
node_modules/.bin/tsx spikes/first-payment/live/verify-public.ts
```

It checks genesis, canonical blocks, transactions, receipts, balances, nonces and code lengths using [historical RPC reads](https://rpc.daisugi-devnet-0.ethpandaops.io). It passed on the three transactions above. It needs no local wallet files. The [original sender](../../spikes/first-payment/live/send.ts) also checked exact account runtime bytes. The public data cannot establish the signing environment independently.

## Decision

Advance standalone Falcon to a browser wallet prototype alongside a lean reference test. Public inclusion removes one uncertainty about Falcon's narrow validation margin. One successful payment cannot establish reliability across client configurations. Only lean received a direct faucet payout. A direct Falcon faucet test requires a fresh undeployed address. Keep existing accounts intact, version the new address profile and test recovery independently before making any default change. No production rollout or security review is implied.
