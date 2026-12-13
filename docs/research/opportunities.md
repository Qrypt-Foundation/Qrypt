# Eighteen directions for Qrypt

[Research index](README.md) · 13 December 2026 · Decision aid, based on the [code](architecture.md), [observations](daisugi-evidence.md), [faucet investigation](faucet.md), [protocol changes](protocol.md) and [competitors](landscape.md)

**Choose one product question. What can I still do with my account, and who else can still act?** The top three projects answer it at transaction, application and network level. The first has existing evidence and a short path to independent review. The third is the highest upside protocol experiment. The faucet case is an immediate acceptance test regardless of rank.

## Scoring

Scores are judgments from 1 to 5. A 1 means weak or speculative, 3 means plausible with material unknowns, 5 means exceptionally strong against the brief. Value is expected usefulness to core developers and the affected wallet user. The only direct friction report is the faucet case. No market validation is assumed.

| Criterion | Weight | A high score requires |
|---|---:|---|
| U · User value | 20% | A concrete decision, safety consequence or reproducible developer problem |
| O · Originality | 15% | A distinct question beyond the closest public demonstration |
| F · Technical feasibility | 15% | Existing evidence or a short path to a falsifiable demo on known infrastructure |
| E · Ecosystem alignment | 25% | An open Ethereum question and a plausible home for the result |
| A · Competitive advantage | 15% | Qrypt-specific assets or accumulated knowledge that others would need time to reproduce |
| L · Long-term potential | 10% | Value survives devnet retirement, standards changes and a new signing scheme |

Multiply each score by its percentage weight, sum and divide by five. Ties prefer ecosystem alignment, then feasibility, then alphabetical order. Differences of a few points are effectively ties. Team size and budget have no artificial ceiling. Network availability and security assumptions still matter.

| # | Direction | Category | U | O | F | E | A | L | /100 |
|---:|---|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | Wallet receipts for partial failure | Wallet | 5 | 4 | 5 | 5 | 5 | 4 | **95** |
| 2 | App access after key rotation | Apps | 5 | 4 | 4 | 5 | 5 | 5 | **94** |
| 3 | Zero-ETH migration and payer retirement | Protocol | 5 | 5 | 3 | 5 | 5 | 5 | **94** |
| 4 | Signature lifetime across devices | Security | 4 | 5 | 3 | 5 | 4 | 5 | **87** |
| 5 | Fund, activate and recover | Wallet | 5 | 3 | 5 | 4 | 4 | 5 | **86** |
| 6 | Fee quotes and refunds | Payments | 5 | 4 | 4 | 4 | 4 | 4 | **84** |
| 7 | Wallet workload across proof formats | Protocol | 4 | 3 | 4 | 5 | 4 | 4 | **82** |
| 8 | Recovery and cancellation drill | Security | 5 | 3 | 4 | 4 | 3 | 5 | **80** |
| 9 | Batch provider and conformance cases | Tools | 4 | 2 | 5 | 5 | 3 | 4 | **79** |
| 10 | Emergency exit without Qrypt servers | Resilience | 4 | 4 | 3 | 4 | 4 | 5 | **79** |
| 11 | Explicit settlement conditions | Payments | 4 | 4 | 3 | 4 | 4 | 4 | **77** |
| 12 | Archive for retiring devnets | Tools | 4 | 3 | 5 | 4 | 3 | 3 | **75** |
| 13 | ERC-7913 threshold signer | Security | 3 | 3 | 3 | 4 | 4 | 4 | **70** |
| 14 | Merchant checkout and duplicate protection | Payments | 4 | 3 | 4 | 3 | 3 | 4 | **69** |
| 15 | Recurring agent budget | Apps | 4 | 3 | 3 | 3 | 3 | 5 | **68** |
| 16 | Private payer selection | Privacy | 3 | 5 | 2 | 3 | 4 | 4 | **68** |
| 17 | Base smart account and USDC gas | Distribution | 4 | 2 | 3 | 3 | 3 | 5 | **65** |
| 18 | Offline PQ signing by QR | Hardware | 3 | 3 | 2 | 3 | 3 | 4 | **59** |

## What would change the order?

| Goal | Weights U/O/F/E/A/L | First | Second | Third |
|---|---|---|---|---|
| Daisugi demo and adoption | 20/15/15/25/15/10 | Wallet receipts for partial failure · 95 | App access after key rotation · 94 | Zero-ETH migration and payer retirement · 94 |
| Everyday usability | 40/5/25/5/5/20 | Fund, activate and recover · 96 | Wallet receipts for partial failure · 95 | App access after key rotation · 94 |
| Protocol research | 10/20/5/40/10/15 | Zero-ETH migration and payer retirement · 98 | App access after key rotation · 95 | Signature lifetime across devices · 94 |

The receipt pair has direct evidence. Its originality comes from showing two identical status vectors with different permissions and a surviving token fee, while the API itself already has precedent. If external teams find the answer routine, lower advantage from 5 to 3 and its score falls to 89. Make the migration test the lead.

The application experiment has a real account and a plausible user harm, with a missing independent relying party. The sponsor experiment depends on the largest number of unsettled rules. A verified two-client environment and successful admission would raise its feasibility from 3 to 4, bringing it to 97. If the canonical payer changes, move effort toward wallet compatibility and published tests.

## First experiment for every bet

1. **Wallet receipts for partial failure** — Reconstruct the [two approvals](daisugi-evidence.md) blind. If other wallets already agree, contribute cases only.
2. **App access after key rotation** — Compare [login, permit and allowance](landscape.md) on the same account after rotation. Require a real app reproducer.
3. **Zero-ETH migration and payer retirement** — Two users, one [PQ payer](protocol.md). Separate a policy rejection from an execution error.
4. **Signature lifetime across devices** — Restore two copies. Can the [signer](protocol.md) bound distinct digests without a central history?
5. **Fund, activate and recover** — Compare [NiceTry and Qrypt](faucet.md) at first receipt and first spend with the operator offline.
6. **Fee quotes and refunds** — Explain [every token debit](daisugi-evidence.md) and assign clipped tips and refund risk. Stop if a fixed transparent quote suffices.
7. **Wallet workload across proof formats** — Match payloads across [native and shared proofs](daisugi-evidence.md). Publish full bytes and latency. Drop speed claims without controls.
8. **Recovery and cancellation drill** — Lose the phone, cancel a takeover, restore a [rotated key](architecture.md). Fail if both devices rely on the same secret.
9. **Batch provider and conformance cases** — Map [EIP-5792](https://eips.ethereum.org/EIPS/eip-5792) batches to frames. Start with status and grouping. Avoid advertising unsupported capabilities.
10. **Emergency exit without Qrypt servers** — Recover [known assets](architecture.md) with Qrypt servers offline and inspect residual authority. Require a portable independent client.
11. **Explicit settlement conditions** — Compare expected and observed swap deltas. Use a reverting on-chain check for enforcement. [Protocol](protocol.md) support varies.
12. **Archive for retiring devnets** — Can a team reproduce a [case](daisugi-evidence.md) without live RPC? Fold into the top project unless third parties contribute.
13. **ERC-7913 threshold signer** — Try a [mixed signer policy](architecture.md) and a verifier change. Reject a configuration with unilateral downgrade.
14. **Merchant checkout and duplicate protection** — Try a [referenced invoice](landscape.md) twice across networks. Reconcile settlement without promising cross-chain atomicity.
15. **Recurring agent budget** — Revoke a [scoped payment](landscape.md) with work pending. Require an identifiable user who wants automation.
16. **Private payer selection** — Measure linkability of [payer and wallet](protocol.md) across two sessions. Suppress privacy claims if amounts or RPC metadata still correlate.
17. **Base smart account and USDC gas** — Prove [first-use admission](architecture.md) and typed permit support. Revisit if partner distribution becomes the primary objective.
18. **Offline PQ signing by QR** — Measure scan retries and end-to-end review on two phones with [large proofs](protocol.md). Hardware isolation needs separate review.

## Bigger changes of direction

- **Become a neutral testing project.** If two independent teams keep the cases and nobody wants the wallet, publish a versioned suite for wallet releases. Let competing wallets supply results. Separate factual compatibility results from sponsorship revenue.
- **Become a recovery product.** If users can receive but cannot activate or restore, prioritize independent exit and a practice recovery on a second device. Avoid a universal “safe” badge. A wallet can verify its own key while an app session survives elsewhere.
- **Become a payer operator.** If repeat use depends on gas access and a public pool admits sustainable throughput, test transparent quotes and rotation for high-volume signers. Require loss accounting and independent review before considering real assets.
- **Walk away from a standalone wallet.** If the only repeated use is client debugging, make upstream fixtures the deliverable and keep Qrypt as their visual reference. That still meets the Ethereum adoption objective.
