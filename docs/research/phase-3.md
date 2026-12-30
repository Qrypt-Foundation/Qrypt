# Phase 3 · Signatures, execution and transaction inspection

14 December 2026 · [Research index](README.md)

## Try the demo

Run `pnpm app` at the repository root and open [the inspector](http://localhost:5180/inspect). No wallet is required.

- **Daisugi hash** looks up public transactions. Compare [atomic rollback](http://localhost:5180/inspect?tx=0xcefd2a1c29c3525673d273a89c10a237268e182062d0ef5c8a796cdc376a3050) and [sponsored payment](http://localhost:5180/inspect?tx=0x50e49a2bf7cf6239019ae90f5f40836774add21ae95277d82fd09492b467ac16). The [lookup](../../app/src/lib/inspect/lookup.ts) checks chain, genesis and receipt identity. It distinguishes RPC observations from inferred effects. Run `pnpm test:lean:execution` to check actual balance and allowance changes.
- **Raw bytes** decodes locally. Select **Hegotá Qrypt payment** to inspect the signed fixture executed in the reference client. The inspector checks pinned hashes. It does not run the VM or independently verify arbitrary pasted proofs. The [browser suite](../../scripts/e2e-inspector.ts) compares these bytes to the client fixture and tests the two live receipts at phone and desktop widths.
- **Key upgrade** replays a [fixed sequence](../../packages/protocol/src/agile/fixtures/harness-migration.json) with public keys on local chain 31337. Try **Bad proof**, **Switch key** and **Pay with Falcon**. The [model](../../packages/protocol/src/agile/ledger.ts) checks the transaction signatures and replacement key's proof of possession. The failed management frame spends the nonce but leaves the old authority active. A successful change retires the lean key permanently. The address and runtime stay fixed. Never fund these test accounts.

## What is verified

| Command | Scope | Evidence |
| --- | --- | --- |
| `pnpm test:hegota` | Offline Node signer and verifier, canonical message padding, negative cases, envelope compatibility | [Signer tests](../../packages/lean/hegota/test.ts), [upstream vectors and Python cross-check](../../packages/lean/hegota/README.md) |
| `pnpm test:hegota:client` (at commit `28c689a`) | 18 transaction cases and five hash vectors on the pinned Python execution-specs reference implementation. Requires uv and an initial dependency download. | [Runner](../../spikes/hegota-client/README.md), [report](../../spikes/hegota-client/evidence/report.json) |
| `pnpm test:agile` | Nine groups including 16 lifecycle steps, restore requirements, negative proofs and byte comparisons to the migration harness | [Profile](../../packages/protocol/src/agile/README.md), [Nethermind experiment](../../spikes/first-payment/migration/README.md) |
| `pnpm test:inspect` | Web build, local vectors, version refusal, key upgrade and read-only public examples | [Inspector](../../app/src/routes/inspect.tsx), [browser checks](../../scripts/e2e-inspector.ts) |

The Qrypt signer produced a 1,000 wei payment on synthetic chain 33089. The reference account was bound to the hash of that test key. Its nonce advanced from zero to one and the recipient gained 1,000 wei. Increasing the amount by one wei after signing invalidated the proof. The reference implementation charges 100 gas for warm access in addition to the 21,200 verifier cost. Qrypt now reserves 21,300. Both 21,200 and 21,299 failed. The fixture also reserves 183,600 state gas for creating the recipient. Omitting that budget caused an included transaction with a failed transfer. These costs apply to the [pinned revision](https://github.com/ethereum/execution-specs/tree/58942c65b3f1e13b4fc513d5a0b0ab22455ae252/src/ethereum/forks/bogota).

## Release boundaries

The Hegotá work uses a synthetic block, a test account and a Node-only signer without constant-time or usage-count guarantees. It establishes neither production client admission nor browser key custody. Live Hegotá signing remains disabled.

The algorithm switch uses Daisugi-style transactions and a separate account template. It cannot rewrite existing wallets or transfer an address between networks. Before enabling real wallet creation, verify the target network accepts the Falcon work budget, bind app signatures to chain and account, define recovery for the replacement scheme and review the contract and signer. The inspector uses only public fixtures and never requests wallet access.
