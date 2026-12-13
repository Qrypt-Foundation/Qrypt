# Expired Uniswap v4 swap · Daisugi block 180370

The [browser wallet](../../app/src/lib/lean/account.ts) built a 0.1 test USDC → ETH swap. A local test harness held the signed transaction until the two-minute router deadline passed. No bytes were changed. The [public transaction](https://explorer.daisugi.fyi/tx/0xcefd2a1c29c3525673d273a89c10a237268e182062d0ef5c8a796cdc376a3050) failed as intended. The wallet displayed “Swap · failed”.

Run `pnpm test:lean:execution` to [verify historical state](../../scripts/verify-lean-execution.ts) without a wallet. The verifier checks the exact approval calls, atomic batch flags, deadline against the inclusion timestamp, canonical receipt and state at blocks 180369 and 180370.

| Frame | Receipt | Lasting state |
| --- | --- | --- |
| Account verification | Success | Sender nonce advanced from 7 to 8 |
| USDC approval to Permit2 | Success | Original allowance restored |
| Permit2 approval to Universal Router | Success | Original amount, expiry and nonce restored |
| Router execution | Failed | USDC unchanged, no ETH received |

The sender paid 341,552,390,850 wei. A successful approval frame alone does not establish a persistent approval. This evidence covers an expired single-hop swap on Daisugi. It does not prove every failure path or future fork behaves identically.
