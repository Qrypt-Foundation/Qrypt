# When a frame transaction fails, what should the wallet report?

**Discussion draft for the [PQAI App and Wallet Impact call, 15 December 2026, 14:00 UTC](https://github.com/ethereum/pm/issues/2343)**

Qrypt · Daisugi devnet · Observations from 13 December 2026 · No proposal has been submitted

**Update, 16 December 2026.** At the wallet call, Uniswap Labs asked for a per-frame `outcome` field on frame receipts ([PQAI #001](https://forkcast.org/calls/pqai/001/) 01:36:50, [video](https://youtu.be/p0TJ1uDb5Pk?t=5293)). lightclient said he would think about it more. [Execution APIs #907](https://github.com/ethereum/execution-apis/pull/907) is the venue. This brief remains unsent. See [report 28](pq-roadmap-dec-2026.md#receipts).

## A reproducible case

Two transactions on Daisugi have the same RPC status, `0x0`, and the same frame statuses, `1 1 1 1 0`. One left a token approval behind. The other rolled it back. Both paid the same fee.

| Observed | [Transaction A](https://explorer.daisugi.fyi/tx/0xa75d74b6c453bf466d3b9163ba3f93a1c367dbf2f61139b53ed56eb704fb1354) | [Transaction B](https://explorer.daisugi.fyi/tx/0x96e7a72d6de28ddddac25c8630a7b8cfe38a2d80c0919955b58935451872538b) |
|---|---|---|
| Block | 175166 | 175167 |
| Frames 0 to 2 | Falcon VERIFY, EOA pays, 0.072403 test USDC repaid | Same |
| Frame 3 | Approve 111 tEUR base units, grouped with frame 4 | Approve 222 base units, independent |
| Frame 4 | USDC transfer fails | USDC transfer fails |
| Persisting allowance, read from tEUR | 0 | 222 base units |
| Suggested user message | Transfer failed. Approval rolled back. Fee paid. | Transfer failed. Approval still active. Fee paid. |

These are deliberate controls from [Qrypt's atomicity check](../../scripts/check-atomic.ts), running on the Nethermind Daisugi profile `af50ed19`. In [a separate swap](https://explorer.daisugi.fyi/tx/0x4e374972ec036268abd1ffbcb7e606a7df31230a675673b4d23c0d3dd9526643), two approvals executed, the router failed and the only surviving event was repayment. [Transaction details, state reads and limitations](daisugi-evidence.md).

## Where the standards meet

- [EIP-8141](https://github.com/ethereum/EIPs/blob/2a8d5a46622e01fe04eb602965c33fdd1cc6d57f/EIPS/eip-8141.md#L285-L297) records execution by frame. The [proposed RPC projection](https://github.com/jxom/execution-apis/blob/ee6168bf8d11e4105adf777c3d37f1c5283993e8/src/schemas/receipt.yaml#L147-L179) can correctly report failure twice. The difference appears when the transaction's grouping flags are joined to the receipt.
- If a dapp requested only frames 3 and 4, and repayment counts solely as gas, [EIP-5792](https://eips.ethereum.org/EIPS/eip-5792#wallet_getcallsstatus) and [draft ERC-7902's status rules](https://github.com/ethereum/ERCs/blob/ecb2c8c865151d054de150d40b4df18e3ed9906e/ERCS/erc-7902.md#L447-L469) suggest `500` for A and `600` for B. The inputs were CLI calls. This mapping is a proposed interpretation, not an observed wallet RPC response.
- [ERC-7902's paymaster capability](https://github.com/ethereum/ERCs/blob/ecb2c8c865151d054de150d40b4df18e3ed9906e/ERCS/erc-7902.md#L160-L176) excludes both a payer without code and token repayment. Qrypt uses both. Its token fee covers a cap and can exceed the payer's network debit.

## Questions for maintainers

1. **Wallet authors.** When a wallet inserts a token repayment outside an atomic group, can the wallet report `500` and `atomic: true` for the requested calls? Does the answer change if the debit includes a service margin? Should the wallet decline that combination until the fee is explicitly authorized and separately represented?
2. **Client and RPC authors.** Will consumers be able to join ordered frames, including grouping flags, to receipts and recover actual payer cost under a clipped tip? [Execution APIs #907](https://github.com/ethereum/execution-apis/pull/907#discussion_r4586216816) discusses the price field. A wallet also needs to distinguish payer cost from the token transfer.
3. **Testing teams.** Would a pair of cases with matching execution statuses and different post-state be more useful as execution fixtures, RPC comparisons, or wallet API tests? Which existing suite would take them?

**Proposed contribution.** Publish the transaction shape, pinned client and fork, requested-call mapping, resulting receipt, balance and allowance checks, and expected wallet output. Reconstruct the same intent on the target fork with its own keys, wire format and gas schedule. Keep RPC, wallet and state expectations separately testable. Qrypt makes no claim of Hegotá execution from these Daisugi examples.
