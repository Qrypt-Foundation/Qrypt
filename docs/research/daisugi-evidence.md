# Two failed transactions, two different permissions

[Decision memo](README.md) · [Brief for the Ethereum community call](core-dev-brief.md) · 13 December 2026

**A wallet that says only “failed” can leave its user with the wrong answer to “Can that spender still use my tokens?”** Qrypt already has two public devnet transactions that make this visible. They also give client and wallet authors the same examples to discuss.

These are read-only observations of prior tests on Daisugi. All amounts are test assets. The observations below preserve the useful facts if the network is retired. They are not signed transaction files, executable fixtures, an audit, or evidence of customer demand.

## The pair

The repository's [atomicity check](../../scripts/check-atomic.ts) asks the demo account to approve a small test tEUR allowance, then attempt a USDC transfer larger than its balance. It does this once with both calls grouped atomically and once without. Qrypt separately repays the sponsor in frame 2.

| Observation | [Block 175166 · atomic](https://explorer.daisugi.fyi/tx/0xa75d74b6c453bf466d3b9163ba3f93a1c367dbf2f61139b53ed56eb704fb1354) | [Block 175167 · independent](https://explorer.daisugi.fyi/tx/0x96e7a72d6de28ddddac25c8630a7b8cfe38a2d80c0919955b58935451872538b) |
|---|---:|---:|
| Account nonce | 3 | 4 |
| tEUR approval requested, base units | 111 | 222 |
| Flag on frame 3, the approval | `0x4` joins frame 4 | `0x0` |
| RPC transaction status | `0x0` | `0x0` |
| Frame statuses in order | `1 1 1 1 0` | `1 1 1 1 0` |
| Surviving logs | Sponsor transfer | Sponsor transfer and approval |
| Allowance before → after, base units | 0 → **0** | 0 → **222** |
| USDC repayment to sponsor | 0.072403 | 0.072403 |
| Payer's ETH balance decrease, wei | 449,617,147,298 | 450,082,150,553 |
| Wallet interpretation for the two requested calls | Neither took effect | Approval persisted, transfer failed |
| Candidate calls status if only frames 3–4 were requested | **500** | **600** |

Both approvals executed successfully. In the atomic case, the later failure undid the approval and discarded its log. In the independent case, the approval remained. A historical `allowance` read at blocks 175165, 175166, 175167, 175172 and 175384 returned **0, 0, 222, 222, 222** respectively. The test token uses six decimals, so 222 is 0.000222 tEUR. The small amounts distinguish the two attempts. The nonces and amounts differ as well as the grouping flag. These differences rule out a controlled gas benchmark.

**Why the last row is conditional.** These were CLI transactions. No dapp issued a `wallet_sendCalls` request and neither code was returned by Qrypt. [EIP-5792](https://eips.ethereum.org/EIPS/eip-5792#wallet_getcallsstatus) distinguishes a fully reverted batch with only gas changes from one with surviving call effects. [Draft ERC-7902](https://github.com/ethereum/ERCs/blob/ecb2c8c865151d054de150d40b4df18e3ed9906e/ERCS/erc-7902.md#L447-L469) explains the mapping, including earlier successful frames rolled back by their atomic group. Its [paymaster capability](https://github.com/ethereum/ERCs/blob/ecb2c8c865151d054de150d40b4df18e3ed9906e/ERCS/erc-7902.md#L160-L176) excludes a code-less payer and has no slot for a token repayment. Both apply to Qrypt. Treating the debit as a wallet fee is an explicit hypothesis to bring to the authors. If the application itself requested that transfer, it would be a surviving call too. A generic explorer cannot infer this distinction from receipts alone.

### What the five lights mean

| Index | Actual purpose | Execution gas in 175166 / 175167 | What persisted |
|---|---|---:|---|
| 0 | Falcon account approves execution | 366,852 / 367,317 | Validation passed |
| 1 | Sponsor approves payment | 2,600 / 2,600 | Sponsor became the payer |
| 2 | Repay sponsor in test USDC | 15,112 / 15,112 | Transfer in both |
| 3 | Approve test spender in tEUR | 26,905 / 26,905 | Second approval only |
| 4 | Deliberately failing USDC transfer | 774 / 774 | Neither transfer |

The [pinned frame rules](https://github.com/ethereum/EIPs/blob/2a8d5a46622e01fe04eb602965c33fdd1cc6d57f/EIPS/eip-8141.md#L285-L297) store per-frame status in the receipt. A client can derive a transaction-level status. The [proposed RPC schema](https://github.com/jxom/execution-apis/blob/ee6168bf8d11e4105adf777c3d37f1c5283993e8/src/schemas/receipt.yaml#L147-L179) derives failure in both cases. That is consistent with the observations. A dapp needs another level of detail to know which requested effects survived. Logs help corroborate this particular token example. Other contracts need state checks, and an absent event alone does not establish a rollback.

**Real wallet counterpart.** [Block 175172](https://explorer.daisugi.fyi/tx/0x4e374972ec036268abd1ffbcb7e606a7df31230a675673b4d23c0d3dd9526643) contains an intentionally failing swap. Two approval frames show successful execution, the router failed and the only surviving log was the sponsor's 0.098606 test-USDC repayment. [Block 175355](https://explorer.daisugi.fyi/tx/0xa784acc330a3a09837f7b87f2eafd5062341bc3d2265030e1cc0f8551f2f573b) shows the positive path. See the [swap test](../../scripts/swap.ts) and [deployment record](../../.audit/daisugi-port.tsv). The independent-call example is a separate CLI control. Qrypt's normal token swap groups its user calls atomically.

## The price a user sees and the cost a payer incurs

The [wallet builder](../../packages/frametx/src/wallet.ts) rounds up a repayment based on the total maximum fee. The [app](../../app/src/lib/qpay.ts) uses a ceiling of 20,000,000 wei per gas and a priority fee of 1,000,000. The transaction builder also [budgets conservatively for intrinsic gas](../../packages/frametx/src/tx.ts). The rate of 3,000 test USDC per ETH comes from the [deployment](../../deployments/701563864.json). It is not a market price.

| Statistic | Observed value |
|---|---:|
| Distinct receipts matching the selection below | 33 in 33 blocks |
| First VERIFY gas, minimum / median / maximum | 365,590 / 367,038 / 368,579 |
| Total transaction gas, minimum / median / maximum | 427,294 / 449,614 / 590,825 |
| RPC effective gas price, all 33 | 1,000,007 wei per gas |
| Sum of token repayments | 2.178669 test USDC |
| Sum of payer balance decreases | 15,884,085,187,818 wei |
| Same decreases at the configured rate | 0.047652255563454 test USDC |
| Repayment divided by converted cost, per receipt, min / median / max | 29.53× / **31.99×** / 66.48× |
| Ratio of totals, a different statistic | 45.72× |

For example, the [payment in block 175117](https://explorer.daisugi.fyi/tx/0xb9b798075bb0f521d3dcf9e0acb58f3feaeb57c0b4e82f72b583f323b3b7492e) cost the sponsor 462,942 × 1,000,007 = 462,945,240,594 wei. At the configured rate this is 0.001388835721782 test USDC. The user paid 0.041012. The median ratio above is computed on individual receipts, without rounding intermediate values.

A wallet should distinguish the **maximum authorized**, **token amount actually transferred**, **native network charge**, **separate service fee if any**, and **who receives a refund if one exists**. Qrypt has no automatic token refund. The high multiple reflects conservative caps and a very low devnet base fee. It says nothing about mainnet fees, sponsor profit, or a production price.

**RPC nuance.** For these 33 blocks the product of gas used and the reported price exactly matched the sponsor's net ETH decrease block by block. This independent check used 52 distinct balance snapshots. A block balance delta need not isolate one transaction if the payer has other activity. The [newer fee rules](https://github.com/ethereum/EIPs/blob/2a8d5a46622e01fe04eb602965c33fdd1cc6d57f/EIPS/eip-8141.md#L550-L568) can make `GASPRICE` a lower bound when the maximum clips the tip. The [RPC review](https://github.com/ethereum/execution-apis/pull/907#discussion_r4586216816) gives an example. The sample did not exercise that case. For an unexplained difference, display an estimate or unknown until the actual debit is reconciled.

## A second demo already in the same block

In [Qrypt's payment block 175384](https://explorer.daisugi.fyi/tx/0x25c2f3fd10803d00e7c1d8765f592bc910f1ec7be3c7d18755d8f4e074f48b50), five other transactions began with a 96-byte dependency frame, mode 4, scheme `0x10`. [One example](https://explorer.daisugi.fyi/tx/0xf59d0395d3505ef909ae964280c80fa5ac5fa77132463cd7ab8d2e7c0d7954c7) used a claim, VERIFY and SENDER. The block contained a 268,080-byte `starkProof`. Qrypt's four frames began directly with its Falcon VERIFY. It did not participate in that aggregate.

That contrast is worth showing. The [network implementation](https://notes.ethereum.org/@ethpandaops/daisugi-devnet-0) and [Project Eleven's description](https://research.projecteleven.com/articles/contributing-to-daisugi-post-quantum-devnet) distinguish data in the transaction, proof material sent alongside it and the proof shared by the block. A 96-byte claim excludes both full signatures off the transaction and the shared proof. Display all three separately. Never assign an entire block proof to one payment, equate its byte count to gas, or call these dissimilar workloads a head-to-head benchmark.

<details>
<summary>Ten consecutive finalized blocks around the payment</summary>

| Block | Transactions | Leading 96-byte scheme 0x10 claims | Shared proof bytes |
|---:|---:|---:|---:|
| 175380 | 6 | 6 | 257,440 |
| 175381 | 5 | 5 | 258,656 |
| 175382 | 4 | 3 | 257,696 |
| 175383 | 7 | 6 | 259,680 |
| 175384 | 6 | 5 | 268,080 |
| 175385 | 5 | 5 | 258,304 |
| 175386 | 5 | 5 | 258,688 |
| 175387 | 5 | 5 | 259,104 |
| 175388 | 5 | 5 | 260,192 |
| 175389 | 5 | 5 | 259,616 |
| **Total** | **53** | **50** | **2,597,456** |

Median proof size was 258,896 bytes. This deliberately short window covers one Qrypt web test. It establishes coexistence of two execution paths. It cannot establish user adoption, unique senders, chain capacity, causal scaling, or the break-even point for aggregation. The network can carry generated test traffic.

</details>

## How to check the observations

- **Scope.** Read-only JSON-RPC against [ethPandaOps](https://rpc.daisugi-devnet-0.ethpandaops.io) on 13 December 2026 UTC. Chain `701563864`, Nethermind `v2.3.0-preview+af50ed19-f`, genesis `0x3c3a46744395b7beae03e0f994ec80c46d1b8d7646aced7e7b0501dcded7765d`. The observed head advanced from 175432 to 175457. The finalized height subsequently checked was at least 175405. All cited blocks precede it.
- **Selection.** Blocks **174990–175384 inclusive**, from the manifest's start to the last production web smoke test in the project handoff. Use `eth_getLogs` for the deployed MockUSDC's `Transfer` to the manifest's sponsor, any sender. Deduplicate transaction hashes. Match `eth_getTransactionReceipt` payer to sponsor and the transfer log to frame 2. All 33 events met those criteria. This selects successful reimbursements, omits rejected attempts and would miss an unrepaid transaction. Three last calls failed in the deliberate controls. This is not a failure-rate estimate.
- **Amounts.** Read each transfer in six-decimal base units. Use `eth_getBalance` for the sponsor at the preceding and including block and compare the difference to receipt gas × reported price. Convert wei at 3,000 ÷ 10¹⁸. The expanded rows preserve the inputs.
- **Pair.** Use `eth_getTransactionByHash` for the flags, call targets and amounts, then the receipt for status and surviving logs. Read the deployment's tEUR `allowance(demo account, test spender)` with historical `eth_call` at the block heights above. The spender is `0x000000000000000000000000000000000000a70a`. An endpoint without historical state cannot verify this step. Do not run the send scripts to verify old data.
- **Block proof.** Request `eth_getBlockByNumber` with full transaction objects for 175380–175389. Count leading mode-4 frames with 96 data bytes whose first 32-byte word equals 16. Measure the bytes of the block's hex `starkProof` excluding the `0x` prefix. This inspects RPC representation only. It does not independently verify the STARK.

| Block | Canonical block hash observed |
|---|---|
| 175166 | `0x8d3d7405d5d46e2c67684c7e2f11084b284a804b9ebf9c822e80f43a7e4a0f91` |
| 175167 | `0x3feb1aaf4ff67bd4097d102207ff21661eb7ba1c95708e852bf85c9fb3286331` |
| 175384 | `0x4b8d1ddc29beafee3744f3db2b9151b18dfc74e6508df8bd8e03a618213d0f67` |

<details>
<summary>All 33 receipts, with one link per transaction</summary>

Frame statuses are concatenated in execution order, starting at frame 0. The last column is millionths of test USDC. The balance decrease is per block. There is one matched transaction per block.

| Block and transaction | Statuses | First VERIFY gas | Receipt gas | Payer decrease in wei | Repayment units |
|---|---|---:|---:|---:|---:|
| [175117](https://explorer.daisugi.fyi/tx/0xb9b798075bb0f521d3dcf9e0acb58f3feaeb57c0b4e82f72b583f323b3b7492e) | `1111` | 367038 | 462942 | 462945240594 | 41012 |
| [175142](https://explorer.daisugi.fyi/tx/0xdedf02d4e4f8f1f433b77bc676808349523f81093318dcdff9f564aea9ce92fb) | `1111` | 366148 | 427852 | 427854994964 | 41012 |
| [175164](https://explorer.daisugi.fyi/tx/0xa33d9771a5a73e448b909bdbec2ab24cbf68bfb61a17f7876d8ca3203b3ed973) | `111111` | 368579 | 577518 | 577522042626 | 98606 |
| [175166](https://explorer.daisugi.fyi/tx/0xa75d74b6c453bf466d3b9163ba3f93a1c367dbf2f61139b53ed56eb704fb1354) | `11110` | 366852 | 449614 | 449617147298 | 72403 |
| [175167](https://explorer.daisugi.fyi/tx/0x96e7a72d6de28ddddac25c8630a7b8cfe38a2d80c0919955b58935451872538b) | `11110` | 367317 | 450079 | 450082150553 | 72403 |
| [175169](https://explorer.daisugi.fyi/tx/0x63069c3e0d4cf5932833ff9a0faa52ea9ca010bd78827f329f473baa37db7b0b) | `111111` | 367131 | 533329 | 533332733303 | 98606 |
| [175170](https://explorer.daisugi.fyi/tx/0x7f96cb5d56a054a54bb9cb21fe1d8afedcbb20a446853461b324352b4e292134) | `111111` | 366520 | 590825 | 590829135775 | 114451 |
| [175171](https://explorer.daisugi.fyi/tx/0xb2d2d1c1ea9d8fea2a85a0528b042d6daf1a218bd5e668da2d37df89e8e0c9dd) | `1111` | 366852 | 510200 | 510203571400 | 83669 |
| [175172](https://explorer.daisugi.fyi/tx/0x4e374972ec036268abd1ffbcb7e606a7df31230a675673b4d23c0d3dd9526643) | `111110` | 367224 | 505650 | 505653539550 | 98606 |
| [175214](https://explorer.daisugi.fyi/tx/0x550e0341eb0b9810414b20e4cbb1d0dc30ea9feeb1bf45697a889af1bc92e001) | `1111` | 367503 | 429207 | 429210004449 | 41012 |
| [175217](https://explorer.daisugi.fyi/tx/0x7e66f1c8c7a8bcf6f4311f04e848ba9e3cf16f1da4ddcaef36fa018ba9378100) | `1111` | 365962 | 427666 | 427668993662 | 41012 |
| [175220](https://explorer.daisugi.fyi/tx/0x207394ef646696f6167535b43a4c9d7da1cb6ce0f950178ca39d9805772342e9) | `111111` | 366945 | 558784 | 558787911488 | 98606 |
| [175221](https://explorer.daisugi.fyi/tx/0x9d83cead0a912aa36af577a1c0a28c2449ceb5df3b14ecac13634529202da35d) | `111111` | 367596 | 574801 | 574805023607 | 114451 |
| [175225](https://explorer.daisugi.fyi/tx/0x4aaddff6d1596c7849a0bce6a1cbef6858fc504cc51df96cbd45da0118d7975f) | `1111` | 367317 | 429021 | 429024003147 | 41012 |
| [175226](https://explorer.daisugi.fyi/tx/0x3e85af81e1cbc9a2dd864452ad2b089cf453a89dd586422bb27ea7d78b0c09de) | `1111` | 367875 | 454015 | 454018178105 | 54212 |
| [175227](https://explorer.daisugi.fyi/tx/0x639bd31d78e539787943fad2d7a091c78dc62c30943807923a0086259c64ad17) | `1111` | 367968 | 547161 | 547164830127 | 74669 |
| [175228](https://explorer.daisugi.fyi/tx/0xc4a31f6cb239675b920ac3339c14f77f9376b729bd8ec89a8d4da9497d1af7d5) | `1111` | 367689 | 429393 | 429396005751 | 41012 |
| [175231](https://explorer.daisugi.fyi/tx/0xc8b14952d803c1f8862bbef6064e746895bbf7985f1c8ff1799a0424f5269d5f) | `1111` | 366613 | 428317 | 428319998219 | 41012 |
| [175232](https://explorer.daisugi.fyi/tx/0xe53fdae2d9c8633a3590676592856700c9dfcf1aa0f3b35ff086bdade5ba0f7c) | `1111` | 366852 | 428556 | 428558999892 | 41012 |
| [175234](https://explorer.daisugi.fyi/tx/0xeddd911fa2da2d1690819619058211e0512f6e58e3b95e0a1150dfd947b7eb97) | `1111` | 367968 | 429672 | 429675007704 | 41012 |
| [175235](https://explorer.daisugi.fyi/tx/0x6c0adb60ca01446b6e565a68c2c04edd28fc9652e624223507195e29f14e7443) | `1111` | 367131 | 428835 | 428838001845 | 41012 |
| [175236](https://explorer.daisugi.fyi/tx/0xdc249de3dc502b440434874885346a048ec87f7b16c0d3c989e5832e9638b824) | `1111` | 366520 | 545701 | 545704819907 | 74669 |
| [175237](https://explorer.daisugi.fyi/tx/0xb6ae17944186e7acdff6530287ce3a1dc5b5c9a37d7182b78551dd4eb671ba45) | `1111` | 366613 | 428317 | 428319998219 | 41012 |
| [175243](https://explorer.daisugi.fyi/tx/0x565ab0dd75092ceb2d16f465234ca1bfeffb578630f20e53ac1c683630156d51) | `1111` | 367410 | 429330 | 429333005310 | 41012 |
| [175248](https://explorer.daisugi.fyi/tx/0x09a8520051904b9623ff0b7517d22e6886148be49c248059082a7a153a3bb368) | `1111` | 365590 | 427294 | 427296991058 | 41012 |
| [175300](https://explorer.daisugi.fyi/tx/0xa3e34ab0890e46123aee1d489b2ffba48bba129c15f7a4688384523e6c32ac54) | `1111` | 366613 | 428317 | 428319998219 | 41012 |
| [175307](https://explorer.daisugi.fyi/tx/0xfd70160ad9cd6f165faffa580c218c522b297855a82d003dcff40430e477121c) | `1111` | 366520 | 428224 | 428226997568 | 41012 |
| [175309](https://explorer.daisugi.fyi/tx/0x74009715adddcaf17c0c1efffbe0a493d18f58005993cf7f5ad6b61396e4d640) | `111111` | 367503 | 559338 | 559341915366 | 98606 |
| [175310](https://explorer.daisugi.fyi/tx/0x2d2a9f71b4311e4b3d9555784b834a329979dd8f461a31155005501b2cafe733) | `111111` | 366613 | 573854 | 573858016978 | 114451 |
| [175352](https://explorer.daisugi.fyi/tx/0xe4935971c4d19cba75d0b84ed8a4fc9ff5672144bb1a4a614bffa5bdb5c2e03c) | `1111` | 367410 | 429114 | 429117003798 | 41012 |
| [175355](https://explorer.daisugi.fyi/tx/0xa784acc330a3a09837f7b87f2eafd5062341bc3d2265030e1cc0f8551f2f573b) | `111111` | 366852 | 557966 | 557969905762 | 98606 |
| [175356](https://explorer.daisugi.fyi/tx/0x09b34a03f18c20b7b73e472818553bf6bafcd9461cc888e90a10bdd6f895d456) | `111111` | 367317 | 574526 | 574530021682 | 114451 |
| [175384](https://explorer.daisugi.fyi/tx/0x25c2f3fd10803d00e7c1d8765f592bc910f1ec7be3c7d18755d8f4e074f48b50) | `1111` | 366852 | 428556 | 428558999892 | 41012 |

</details>
