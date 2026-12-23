# Comment for execution-apis #907

**Draft. Not posted.** Qrypt posts this itself, on [execution-apis #907](https://github.com/ethereum/execution-apis/pull/907). Written against head [`a268a205`](https://github.com/ethereum/execution-apis/pull/907/commits/a268a20568296b21319f2564f46b34de003cc487). Background is in the [discussion brief](../core-dev-brief.md) and the [devnet-0 full port](../hegota-transition.md#live-results).

---

We run a frames wallet, Qrypt, on hegota-devnet-0. We support the required `outcome` field in the current head. Here are three cases from our runs where frame `status` alone was not enough.

**1. Same statuses, different state.** On the Daisugi devnet (Nethermind `af50ed19`, before Hegotá) we sent two controls. Both had frame statuses `1 1 1 1 0` and a transaction status of `0x0`. In the first, an approval sat in an atomic batch with the failing transfer and rolled back. In the second, the approval was independent and stayed, at 222 base units. The receipts could not tell them apart. We had to join the batch flags from the transaction and read the allowance. With `outcome`, the first approval reads `rolledBack` and the second reads `succeeded`. [Receipts and state reads](https://github.com/Qrypt-Foundation/Qrypt/blob/28c689a93ff2d602e0d2e16fe11f279a710749d3/docs/research/daisugi-evidence.md).

**2. A swap rollback on hegota-devnet-0.** Block 3343, tx `0x31ea15778617ae9c68b65172b2b2fa018ca01e3876f9d9f5627ed6ace2741859`. Eight frames with statuses `1,1,1,1,1,1,1,0`. The router call failed, so the approvals in the same batch rolled back and the Permit2 allowance stayed 0. The test USDC repay to our sponsor sat outside the batch and landed. Today the rolled-back approval and the kept repay both read `1`. `outcome` separates them. [Run record](https://github.com/Qrypt-Foundation/Qrypt/blob/28c689a93ff2d602e0d2e16fe11f279a710749d3/spikes/hegota-live/p6-v2-shapes.json).

**3. Top-level status.** The public devnet-0 RPC adds a transaction-level status, and the nodes behind it disagreed. In block 8429, 41 of 46 frame transactions reported `0x0` while every frame had status `1`. One receipt flipped from `0x1` to `0x0` between reads. We now judge success from frames only. If top-level `status` becomes required on type 0x6, a rule that derives it from the frame outcomes would avoid this. [Probe script](https://github.com/Qrypt-Foundation/Qrypt/blob/28c689a93ff2d602e0d2e16fe11f279a710749d3/spikes/hegota-live/p7-receipt-race.ts).

We can turn these into fixtures with the transaction shape, the expected receipt and the state checks, for whichever suite you prefer.
