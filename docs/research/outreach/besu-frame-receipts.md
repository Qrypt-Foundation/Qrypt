# Besu: frame transaction receipts have no `frameReceipts` or `payer`

Draft for an issue at [hyperledger/besu](https://github.com/hyperledger/besu/issues). Not posted.

**Title:** `eth_getTransactionReceipt` on hegota-devnet-1 omits `frameReceipts` and `payer` for type 6

On hegota-devnet-1 (chain 702633016), Besu `v26.12-develop-ff95061` answers `eth_getTransactionReceipt` for an EIP-8141 transaction without `frameReceipts` and `payer`. Geth, Reth, Nethermind, Erigon, Ethrex and Nimbus return both, as [execution-apis #907](https://github.com/ethereum/execution-apis/pull/907) describes.

EIP-8141 has no transaction-level status, so without the frames a wallet cannot tell whether the calls took effect. The public RPC spreads requests over all clients, and the answer then depends on which one was asked.

To see it, ask for `0x330421a75a3c85adf457ae196f5f0e967029509b807190e85a1995728bc28cab` (block 8265) with the header `X-ERPC-Use-Upstream: *besu*` and then `*nethermind*`:

| Client | Fields that only one of them has |
| --- | --- |
| Besu | `blobGasPrice`, `blobGasUsed` |
| Nethermind | `frameReceipts`, `payer` |

Checked on 31 December 2026.
