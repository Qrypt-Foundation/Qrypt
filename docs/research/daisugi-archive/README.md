# Daisugi devnet-0 archive

[Research index](../README.md) · 15 December 2026 · Read-only snapshot of a retired test network

Daisugi stopped producing blocks at **187245** (14 December 2026, 15:38 UTC). This directory keeps the public evidence Qrypt cited from it, so the findings can still be checked offline after the RPC and explorer go away. Everything here is public chain data. All amounts are devnet test assets.

## Check it

```sh
npx tsx scripts/archive-daisugi.ts           # offline, no network
npx tsx scripts/archive-daisugi.ts --fetch   # rebuild from https://daisugi.fyi/rpc, then check
```

The offline check makes no network calls. It confirms:

- `archive.json` matches `archive.json.sha256`.
- The genesis header re-hashes to `0x3c3a4674…7765d`, the genesis pinned in [profiles.ts](../../../packages/protocol/src/profiles.ts).
- Each of the 46 transactions' raw bytes hash to its id. Frame transactions decode with [`@qpay/frametx`](../../../packages/frametx/src/tx.ts) to the receipt's sender and frame count. Each id sits at its receipt's index in the archived block, and the receipt names that block's hash.
- Consecutive archived blocks link by `parentHash`.
- Every bytecode hashes to its key. The CREATE2 deployer, the leanSPHINCS verifier and the Falcon account match the pins in the wallet profile and [deployment](../../../deployments/701563864.json).
- The historical reads reproduce the published findings:
  - The tEUR allowance series is 0, 0, 222, 222, 222, from [the evidence memo](../daisugi-evidence.md).
  - `publicKey()` changes at the rotation block.
  - Both approvals are unchanged across the [expired swap](../atomic-rollback.md).
  - All nine Phase 2 wallet ETH, nonce and USDC deltas net of fees match.
  - ETH payments reach the recipient.
  - All 33 sponsor debits equal receipt gas × price.

A rebuild pins every state read to block 187245, so it reproduces the file byte for byte. Two rebuilds on 15 December 2026 produced identical hashes. The fetch path refuses any method outside a read-only allowlist and needs no keys or wallet files.

## Pins

| | |
|---|---|
| Chain | 701563864, Nethermind `v2.3.0-preview+af50ed19-f` |
| Genesis | `0x3c3a46744395b7beae03e0f994ec80c46d1b8d7646aced7e7b0501dcded7765d` |
| Last head | 187245 · `0xd150f0cbf4cd9fb8a0842de990c895adcc39a60929aac93639c4cdc99c4127a5` |
| Head state root | `0x82c014553fcdc691bea26121168b4f74a50794c38f24ff79a3544fed3f8b0f89` |
| `archive.json` sha256 | see `archive.json.sha256` |

## Phase 2 receipts

| Block | Transaction | Status | Frames | Gas | What it shows |
|---:|---|:-:|:-:|---:|---|
| 180302 | `0x99b5c54aab9780f2da431771dafffbe3ead13b86bc0685689255ea9aab4c8d03` | 1 | — | 21,000 | Faucet funds the wallet |
| 180308 | `0xbfb794336dc92c521ed221dc0a4ba984b47dd8b2ffe22abd1914193f647c0435` | 1 | `111` | 371,698 | Activation and 0.001 ETH payment |
| 180317 | `0x7b9647a3a8c6942b17d4faeb96269c5d9546763a6ebe4930d81dd664fa1a0b65` | 1 | `11` | 322,730 | Restored wallet pays 0.0001 ETH |
| 180319 | `0x231abcf09bc69918f57f243cf3bdb338bb9848f7c5ca33a9479cda02d4fe5b5a` | 1 | `11` | 336,560 | Swap 0.001 ETH → 3.015733 USDC |
| 180321 | `0x026c98728bcc5fae56a38ad0ea279b0dfb3ba39afec4a52172df4ff2359a50bf` | 1 | `1111` | 341,550 | Swap 0.1 USDC → ETH via Permit2 |
| 180340 | `0xbaa3d335a843def56a91d44aab23514f5273f6157487707afd99d384bc6670b8` | 1 | `11` | 324,170 | Same-address key rotation |
| 180342 | `0xb89a86952968300f53ca43c5074e538060454221a5dc2ac7a350f978e29edd26` | 1 | `11` | 322,730 | Payment with the rotated key |
| 180370 | `0xcefd2a1c29c3525673d273a89c10a237268e182062d0ef5c8a796cdc376a3050` | 0 | `1110` | 341,550 | Expired swap, approvals rolled back |
| 180372 | `0x50e49a2bf7cf6239019ae90f5f40836774add21ae95277d82fd09492b467ac16` | 1 | `1111` | 332,830 | USDC-sponsored transfer |

The archive also holds:

- The three [first lean payments](../live-payments.md), blocks 179088–179095.
- The Falcon deployment at 175113.
- The 33 sponsored Falcon receipts from [the evidence memo](../daisugi-evidence.md), blocks 175117–175384.

## What `archive.json` holds

One record per line. Hex strings are as the node returned them.

- `source`, `genesis`, `head`: endpoint, client version and snapshot height, then full genesis and last-head headers.
- `blocks`: full headers and transaction-hash lists for every cited block, plus 175379–175389 for the shared-proof window.
- `transactions`: group, label, id, raw signed bytes, and the receipt without bloom or duplicated frame logs.
- `code`: runtime bytecode by keccak.
- `accounts`: balance, nonce and code hash at 187245 for the deployer, both verifiers, the Falcon key converter, MockUSDC, tEUR, the Falcon demo account, the sponsor, the six Uniswap v4 and Permit2 contracts, the lean wallets, the faucet and every other transaction participant.
- `calls`: 374 `eth_call`, balance, nonce and code-hash reads, each with its block. They cover token metadata, supplies and balances, pool `slot0` and liquidity, `publicKey()` and `verifier()`, the allowance series, and wallet and sponsor state either side of each cited receipt.
- `proofWindow`: blocks 175380–175389 with transaction count, leading 96-byte scheme-`0x10` claims, `starkProof` size and keccak. The proofs themselves are not stored.

## Limitations

- **Headers after block 318 do not re-hash.** From block 319 Daisugi adds header fields. These include the `starkProofHash` and `blockDepsHash` the RPC returns, and apparently at least one it does not. Standard Prague RLP, with or without the two visible fields, does not reproduce the hash. The `parentHash` chain and receipt-to-block links are therefore internal consistency only. They are not proof against a fabricated archive. Trust rests on the sha256 and on the RPC as observed on 15 December 2026.
- **No Merkle proofs.** The endpoint disables `eth_getProof`, `eth_getStorageAt` and the `debug_*` raw methods. Account state and receipts cannot be proven against `stateRoot` or `receiptsRoot`. Contract state is limited to what public view functions return. Raw storage, such as Uniswap tick data, is not captured.
- **Selected evidence only.** This is the evidence Qrypt cited, not a chain export. Other users' transactions are present only as hashes in block lists. Their counts appear in `proofWindow`. Shared STARK proofs are summarized by size and hash, and nothing verifies them.
- **Unverified bytecode.** Hashes tie the code to Qrypt's pins. No source verification ran for the Uniswap, Permit2 or token contracts.
- **The rebuild needs the RPC.** `--fetch` works only while `daisugi.fyi/rpc` serves historical state. The offline check does not.
- **No private material.** The archive has no keys, `.qpay` files, backups or operator data. Signatures, public keys and addresses in it were already public onchain.
