# A wallet that can explain what changed

[Research index](README.md) · Proposed demo and 90-day research plan · 13 December 2026

**The story.** A developer receives test funds, tries a payment, sees it fail and changes keys. Can the old app still spend? Can the owner get back in? Can they pay again if the sponsor disappears? Ask the audience to predict the answer before showing each state read.

The [two accounts](faucet.md), [failed transactions and fees](daisugi-evidence.md) are independent observations. Present them as separate examples. A single continuous journey, rotation results and cross-client replay would be new work. Use disposable accounts and test assets throughout.

## A five-minute core developer demo

| Time | What to show | What the audience should be able to verify |
|---|---|---|
| 0:00–0:40 | The fresh NiceTry account received 7 ETH. Qrypt failed the faucet check but can receive ETH. | Code at the same block, ordinary transfer receipt, and a simulated Qrypt receive. Explain the activation obligation. |
| 0:40–1:50 | Hide labels and show the two failed calls. Ask which spender still has approval. Reveal grouping flags, logs and state. | Same overall and per-frame statuses. Allowances of zero and 222 base units. A fee survived both. Offer “review approval” where it actually remains. |
| 1:50–2:30 | Separate the authorized maximum, token debit and payer's measured ETH charge. | The [33-receipt sample](daisugi-evidence.md) is test traffic under a fixed quote policy. A fee is distinct from a completed payment. |
| 2:30–3:45 | On a separate fresh test account, leave a small allowance, sign a test login, rotate, reopen the app and attempt restore. | Compare a new ERC-1271 check of the old message, an existing server session, the allowance and the new backup. Show each result independently. |
| 3:45–5:00 | Disable the normal sponsor in a controlled test. Try an independently funded path. Then show the same request under a second network profile if available. | Label the first layer that refuses it. A missing signature, pool rejection, failed execution and app rejection require different remedies. End with [one question for maintainers](core-dev-brief.md). |

For a demonstration today, stop after the measured examples and discuss the proposed next tests. If Daisugi retires, show block-tagged observations with an explicit archive label. A screenshot or summary table cannot independently verify execution.

## The experiment that would make this a real product

A person using a wallet needs a short answer after a failed swap. Show the intended outcome, whether the funds moved, any remaining permissions, fee paid, and whether retrying is safe. A technical view should let a wallet or client maintainer reproduce that answer. Offer revocation as a separate user-authorized transaction. Never infer “safe to retry” from a timeout.

| Test | Expected distinction | Evidence needed before claiming success |
|---|---|---|
| Receive before activation | Predicted, deployed, verified and spendable are four separate states | Same address after recovery, code and key check, first outgoing payment, clean rerun with the operator offline |
| Atomic and independent failures | A successful frame may have its state rolled back | Preserved request-to-frame map, grouping, logs and allowance reads. Change only grouping in a controlled local comparison. |
| Fee and sponsor | A successful debit may coexist with failed calls | Balance checks isolated from unrelated payer activity. Include refusal, clipped tip, repayment failure and concurrent users. |
| Application login | A fresh old-key check should fail under a new sole key. A prior session can survive. | Real relying party, challenge nonce, domain, chain, expiry and session invalidation according to [SIWE](https://eips.ethereum.org/EIPS/eip-4361#session-invalidation). Compare a fresh login with reusing a session. |
| Delegated spending | A stored token allowance survives a key change unless explicitly changed. A signature evaluated later may fail. | Test direct approval, [Permit2 signature transfer](https://developers.uniswap.org/docs/protocols/permit2/concepts/signature-transfer), consumed nonce and expired deadline separately. Never share usable signatures. |
| Recovery interruption | On-chain rotation can finish while backup refresh fails | Interrupt after finality, try old/new backups on separate devices, check pending reconciliation after restart. Distinguish key loss from signer replacement. |
| No receipt yet | Unknown, replaced, included and reverted need different actions | Keep transaction identity through reload, reconcile canonical block and nonce, test late inclusion before resubmission. |
| Protocol migration | A fresh EOA can test old-key disablement only on a supporting fork | [Pinned rules](protocol.md), new-key possession, failed initialization rollback, previous key rejected, principal and payer checks isolated. Never treat an existing Qrypt contract as that EOA. |

## What to hand to maintainers

A minimal case includes fork and client revision, chain and genesis hash, test-only initial state, ordered calls and payer intent, unsigned request, reproducible test keys where appropriate, expected validation outcome, actual RPC responses, before/after state and wallet interpretation. Exclude production keys, user identifiers, reusable signatures and session data. Tag local policy results separately from consensus and UI assertions.

Start with the [execution tests](https://github.com/ethereum/execution-specs), [RPC proposal](https://github.com/ethereum/execution-apis/pull/907) and [wallet API](https://eips.ethereum.org/EIPS/eip-5792). Send each audience only the layer it can decide. A state transition test does not decide presentation. Ask a second team to derive the answer without reading Qrypt code, then compare. Disagreement is useful even if Qrypt is wrong.

## Ninety days from approval

| Window | Proposed work | Evidence to continue or change course |
|---|---|---|
| Days 1–7 | Preserve raw public cases, pin profiles, document faucet support, review the [discussion brief](core-dev-brief.md) and identify a maintainer for each layer. | Another developer can recover both allowance results and explain the fee. If RPC history vanishes, reconstruct controlled fixtures and disclose provenance. |
| Days 8–30 | Demonstrate the first three scenes, repeat with identical starting state, and add one real sign-in service plus a token permission test. | One independent reproduction and one maintainer response. If the receipt issue is already resolved, contribute the pair and move to app continuity. |
| Days 31–60 | Rehearse interrupted rotation and first spend. On a verified next-fork environment compare legacy and PQ payer behavior. | Show at least one independently verified incompatibility or a documented successful route. With no public network, label local results and pursue app tests in parallel. |
| Days 61–90 | Seek a second client or wallet, publish reproducible cases after approval, and present the shortest surprising result. Test a partner integration with no Qrypt backend. | Two independent reproductions, one retained external test or integration, and one real application journey. Count a maintainer decision as learning, track adoption separately. |

These are proposed targets. No team has committed. If no outside project keeps a case, reconsider the standalone testing product. If funding repeatedly blocks first use, elevate activation and exit. If the Ethereum design removes the payer constraint, publish the result and redirect work to app authorization. Transaction volume, screenshots and social engagement alone cannot establish adoption.
