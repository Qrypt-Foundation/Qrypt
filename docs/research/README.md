# Qrypt research index

**19 December 2026 · [December PQ roadmap, 19 December update](pq-roadmap-dec-2026.md#19-december-update).** ACDE #251 scheduled EIP-7851 and EIP-8151 for Hegotá. Devnet-1 is cut on 21 December and launches 21 to 23 December with 160-bit leanSPHINCS and a 40-byte SHAKE256 signing hash. EIP-8141 master already breaks account v2, and devnet-1 plans a mempool with paymasters out, which threatens zero-ETH sponsorship. Qrypt will switch hard to devnet-1 as a developer preview, with a 24-word recovery phrase and a custom account v3. The decisions are in [ADR 0001](../adr/0001-hard-switch-to-devnet-1.md), [ADR 0002](../adr/0002-recovery-phrase-is-the-root.md) and [ADR 0003](../adr/0003-custom-account-v3-until-default-account-has-erc-1271.md). The terms are in the [glossary](../../GLOSSARY.md). Drafts for upstream are in [outreach](outreach/) and have not been posted.

**16 December 2026 · [What the December PQ calls mean for Qrypt](pq-roadmap-dec-2026.md).** Hegotá devnet-1, targeted for 18 to 21 December, will very likely break every Qrypt signing path. The 160-bit leanSPHINCS parameters are merged upstream, and open EIP-8141 changes would alter HASCLAIM, the account key and the signing hash. Devnet-1 is a new genesis, so devnet-0 accounts and test assets stay behind. Ethlabs and the EF are building a canonical PQ account and an interoperability standard for around January, and wallets were asked to wait for them. We recommend preparing the port now and building after ACDE #251 pins the spec.

**15 December 2026 · [Hegotá full port](hegota-transition.md#full-port).** Every Daisugi wallet feature except the Falcon profile now runs on Hegotá devnet-0. A new account holds no ETH and repays a sponsor in test USDC. Account v2 adds key rotation and ERC-1271 approvals. Every shape landed live in blocks 3339 to 3348. The live mempool caps PROOF + VERIFY at 100,000 gas, so the Falcon profile stays a Daisugi archive.

**15 December 2026 · [Hegotá devnet-0 transition](hegota-transition.md).** The default wallet now targets Hegotá. Qrypt's own first payment landed in block 3124 and a repeat payment in block 3129. Daisugi instructions below are historical. Its services have retired.

**14 December 2026 · Research and local experiments · Ethereum core developers first · 90-day horizon**

## Earlier research

**[Phase 3 · Developer demo](phase-3.md).** Inspect Daisugi receipts, replay the same-address key switch and examine a Qrypt-signed Hegotá payment executed by the reference client.

**[Phase 3 · Hegotá envelope](hegota-envelope.md).** Five upstream hash vectors pass offline. On Daisugi, the [expired swap](atomic-rollback.md) restored both allowances and the [sponsored transfer](lean-sponsorship.md) left wallet ETH unchanged.

**[Key rotation](rotation.md) and [recovery](rotation-recovery.md).** The same Daisugi address accepted a replacement key, rejected the old proof and spent again after file restoration. Passkey recovery tests use a virtual authenticator.

**[Phase 2 · Payments and integration](phase-2.md).** Try the token portfolio, optional sponsorship, swaps, dapp approvals, extension and passkey recovery. See the test coverage and outstanding public checks.

**[Phase 1 · Ethereum upgrade compatibility](ethereum-upgrades.md).** The default web wallet uses Daisugi leanSPHINCS. Hegotá proof encoding is tested offline. Only Daisugi signing is enabled.

**[Try the integrated web profile](wallet-integration.md).** New leanSPHINCS wallets can activate on first spend. Browser tests use simulated receipts. [Public receipts](phase-2-live.md) confirm activation, repeat payment and two swap directions.

**[Custom leanSPHINCS is the leading devnet candidate](programmable-lean.md).** It supports key rotation and app signatures. The [WASM signer](lean-performance.md) took 36.8 ms at the median on desktop Chromium. A separate new account can switch algorithms without moving funds. Check [signer security](lean-security.md) and [profile compatibility](lean-profiles.md) before choosing a verifier or key policy. These are experiments, with no changes to existing accounts.

**[Live first payments](live-payments.md)** confirm public inclusion for both profiles and a direct lean faucet payout. [Browser signing](browser-restore.md) covers the backup and offline checks.

**[Read the feasibility results](feasibility.md)** or [run the experiment](../../spikes/first-payment/README.md). Both account families made a first payment locally. Study 12 proposed a standalone Falcon browser wallet. The current investigation tests whether a programmable lean account can cover the same requirements. Production recovery remains open.

**[Start with the operator-offline first payment plan](first-payment.md).** New users should be able to claim faucet ETH directly, restore the funded address before activation and make their first payment without Qrypt services. Keep existing Daisugi accounts working. Deliver a wallet and reusable tests in 90 days. This decision supersedes the earlier receipt-first sequence below.

## Earlier research recommendation

Make Qrypt the wallet an Ethereum developer can use to answer **“What actually changed, and who can still act?”** Start with two failed Daisugi transactions. Both reported failure, both paid a sponsor, and both had the same five frame statuses. Only one left a spender authorized. [See the receipts and state reads](daisugi-evidence.md). That is a two-minute demonstration with a specific question for wallet and client authors.

Build the longer product story around **keeping access through migration**. A user receives funds, makes a payment, changes keys and checks which apps, permissions and recovery paths still work. The ambitious experiment is keeping a zero-ETH user able to transact when the gas payer must also move away from classical signatures. [The proposed payer rules](protocol.md) create a concrete obstacle worth measuring.

The [NiceTry comparison](faucet.md) adds the first real friction report. Qrypt deploys during signup. NiceTry can wait until first spend. The faucet sees different account states. The revised plan makes direct faucet funding the default for new accounts and retains sponsored flows for existing users.

## Reading guide and source register

Each report links its primary evidence next to the relevant claim. The table identifies what to open first and how strong that evidence is.

| Research | Decision it supports | Main sources and status |
|---|---|---|
| [28 · December PQ roadmap](pq-roadmap-dec-2026.md) | What breaks at devnet-1, and should Qrypt keep a bespoke account? | [PQAI #001](https://forkcast.org/calls/pqai/001/), ACDT #105 to #107, ACDE #249 and #250, breakouts, [lean-sphincs #90](https://github.com/ethereum/lean-sphincs/pull/90), [EIP-8141 open PRs](https://github.com/ethereum/EIPs/pull/12932), [execution-apis #907](https://github.com/ethereum/execution-apis/pull/907). Calls and open PRs, read 16 December. [19 December update](pq-roadmap-dec-2026.md#19-december-update): [ACDE #251](https://forkcast.org/calls/acde/251/), EIP-8141 master `d2bd6d42`, the [devnet-1 page](https://notes.ethereum.org/@ethpandaops/hegota-devnet-1), [lean-sphincs #117](https://github.com/ethereum/lean-sphincs/pull/117) merged, [EIPs #12975](https://github.com/ethereum/EIPs/pull/12975). Decisions in ADRs 0001 to 0003. |
| [27 · Hegotá full port](hegota-transition.md#full-port) | Can every wallet feature run on Hegotá devnet-0 with a zero-ETH account? | [Live shapes](../../spikes/hegota-live/p6-v2-shapes.json), blocks 3339 to 3348. [Account v2 cases](../../spikes/hegota-client/evidence/account-v2-report.json), offline. [Decision log](../../.audit/hegota-port.tsv). Live and offline. |
| [19 · Payments, swaps and app approvals](phase-2.md) | Which features work with leanSPHINCS? | [Browser suite](../../scripts/e2e-lean.ts), [policy tests](../../scripts/check-lean-payments.ts) and read-only Daisugi checks. |
| [20 · Phase 2 public checks](phase-2-live.md) | Can the integrated wallet activate and trade with operator requests blocked? | [Receipt verifier](../../scripts/verify-lean-receipts.ts), blocks 180302 to 180321. Faucet, two payments and two swaps. |
| [21 · Key rotation](rotation.md) | Does an old signature stop working at the same address? | [Historical verification](../../scripts/verify-lean-receipts.ts), blocks 180339 to 180340. |
| [22 · Recovery after rotation](rotation-recovery.md) | Which backups still work? | [Restored payment](../../scripts/verify-lean-receipts.ts), block 180342. [Simulated stale passkey recovery](../../scripts/e2e-lean.ts). |
| [23 · Atomic swap rollback](atomic-rollback.md) | Do approvals survive an expired router call? | [State checks](../../scripts/verify-lean-execution.ts), block 180370. |
| [24 · USDC sponsorship](lean-sponsorship.md) | Who pays for a sponsored lean payment? | [Public fee and transfer checks](../../scripts/verify-lean-execution.ts), block 180372. |
| [25 · Hegotá envelope](hegota-envelope.md) | Can the two transaction revisions be distinguished and hashed independently? | [Five pinned Ethereum vectors](../../scripts/fixtures/hegota-hashes-58942c65b3.json), offline. |
| [26 · Signatures and execution](phase-3.md) | Can a Qrypt-signed proof execute, and how does a wallet switch algorithms? | [Reference report](../../spikes/hegota-client/evidence/report.json), [account tests](../../scripts/check-agile.ts), [inspector](../../scripts/e2e-inspector.ts). Offline execution and public receipt reads. |
| [18 · Ethereum upgrade compatibility](ethereum-upgrades.md) | Which changes require a new wallet implementation? | [Ethereum test release](https://github.com/ethereum/execution-specs/releases/tag/tests-hegota-devnet%40v0.1.0) and [offline tests](../../scripts/check-profiles.ts). |
| [17 · Web wallet integration](wallet-integration.md) | Can the wallet operate without Qrypt services? | [Browser test](../../scripts/e2e-lean.ts) with simulated RPC, [network checks](../../app/src/lib/lean/network.ts) and read-only Daisugi block 179254. |
| [16 · WASM signing latency](lean-performance.md) | Can signing beat 200 ms? | [Chromium benchmark](../../spikes/first-payment/wasm/README.md) and [wallet equivalence test](../../spikes/first-payment/wasm/test/account.ts). Desktop only. |
| [15 · Programmable lean and migration](programmable-lean.md) | Can lean alone cover wallet features? | [Custom account](../../spikes/first-payment/custom/README.md), [migration](../../spikes/first-payment/migration/README.md) and [Nethermind tests](../../spikes/first-payment/README.md). Local only. |
| [14 · Signer security review](lean-security.md) | What blocks use with real assets? | [EthLib](https://github.com/ethereum/EthLib/tree/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8), [local rollback test](../../spikes/first-payment/security/policy.test.ts). Design review only. |
| [13 · leanSPHINCS profile compatibility](lean-profiles.md) | Can a newer signer replace the Daisugi library? | [Cross-verifier test](../../spikes/first-payment/compatibility/check.mjs) and [upstream reference](https://github.com/ethereum/lean-sphincs/tree/a6d1db60a25539857124079b45ddc0c08d9fca65). Incompatible on local EVM. |
| [12 · Live operator-independent payments](live-payments.md) | Did both profiles activate and pay? | [Read-only verifier](../../spikes/first-payment/live/verify-public.ts), Daisugi blocks 179088, 179093 and 179095. Confirmed. |
| [11 · Offline browser signing](browser-restore.md) | Can we restore before funding and sign without Qrypt? | [Browser test](../../spikes/first-payment/live/check.ts), [verifier probes](../../spikes/first-payment/live/probe.ts), Daisugi block 178665. Read-only. |
| [10 · Operator-offline feasibility](feasibility.md) | Which account should we take to the public faucet? | [Reproduction suite](../../spikes/first-payment/README.md), [historical transaction](https://explorer.daisugi.fyi/tx/0xbfc34ad89222f2a1865c0b4d09acbede14080e823f57640f205dc2600d7b9a7b), code at block 178619. Local execution and read-only evidence. |
| [09 · First payment with Qrypt offline](first-payment.md) | What should the team prove first? | User priorities, [deployment receipt](https://explorer.daisugi.fyi/tx/0x2c9bcb54805292f941eaa96844469697082902150001b2017ec5a4a243ec3961), [client admission rules](https://github.com/NethermindEth/nethermind/blob/af50ed19171295395ea12513f6d9464b782f4c5a/src/Nethermind/Nethermind.Core/FrameTxValidation.cs#L309-L330). Plan with local results in study 10. |
| [01 · NiceTry and the ETH faucet](faucet.md) | What happened to our two accounts? | User report, [payout](https://explorer.daisugi.fyi/tx/0x5f24058f3ce68f9d8e5a390b23d0609d76794c752a0121f8768a5daed160e36d), [faucet source](https://github.com/pk910/PoWFaucet/tree/v2.6.0), [distributed wallet](https://nicetry.xyz/). Observed and simulated. |
| [02 · Architecture and roadmap](architecture.md) | What can we keep? | [Decision history](../decisions.md), [original plan](../plan.md), [account](../../contracts/src/QryptAccount.yul) and app source at `42af846`. Code review. |
| [03 · Daisugi evidence](daisugi-evidence.md) | What can we demonstrate now? | [Atomicity check](../../scripts/check-atomic.ts), [Daisugi RPC](https://rpc.daisugi-devnet-0.ethpandaops.io), 33 receipts and ten proof-bearing blocks. Read-only sample. |
| [04 · Protocol and migration](protocol.md) | What would break on the next fork? | [Network plan](https://notes.ethereum.org/@ethpandaops/hegota-devnet-0), [pinned EIP-8141](https://github.com/ethereum/EIPs/blob/2a8d5a46622e01fe04eb602965c33fdd1cc6d57f/EIPS/eip-8141.md). Draft analysis. |
| [05 · Competitors and other ecosystems](landscape.md) | Where is the gap? | [Ethereum exposure study](https://github.com/ethereum/pq-chain-analysis/blob/main/REPORT.md), [pq-frames](https://github.com/rahul-kothari/pq-frames), primary product docs and project claims. |
| [06 · Ranked opportunities](opportunities.md) | Which of 18 ideas should win? | Reports 01 to 05, six criteria, three weighting scenarios. Editorial judgment. |
| [07 · Demo and 90-day plan](demo.md) | How do we test adoption? | Reports 01 to 06, [EF guidance](https://pq.ethereum.org/for-you/), [RPC discussion](https://github.com/ethereum/execution-apis/pull/907). Proposed experiments. |
| [08 · One-page discussion brief](core-dev-brief.md) | What should we ask maintainers? | [App and Wallet Impact agenda](https://github.com/ethereum/pm/issues/2343), [EIP-5792](https://eips.ethereum.org/EIPS/eip-5792) and the two receipts. Unsent draft. |

## Earlier sequence retained for comparison

- **First month.** Get another developer to reproduce the two surviving states. Add one real app's login and permission checks. Publish only after review and authorization.
- **Second month.** Rehearse a lost device, an unavailable sponsor and an undeployed account. Compare a second execution environment only after confirming its exact profile.
- **Third month.** Aim for two independent reproductions, one externally retained test or integration and one end-to-end app journey. If maintainers need only fixtures, let those be the product.

A “first” claim would be premature. [Adjacent projects](landscape.md) already cover PQ accounts, third-party gas, permits and wallet extensions. The time-sensitive opportunity is to give implementers cases they can keep while the interfaces are changing. A general consumer launch or claims of production security would require separate evidence and review.

## Review calendar

[ACDT #107 on 14 December](https://github.com/ethereum/pm/issues/2342) and [the wallet call on 15 December](https://github.com/ethereum/pm/issues/2343) took place. [Report 28](pq-roadmap-dec-2026.md) covers both. At the wallet call, Uniswap Labs raised per-frame receipt outcomes. Qrypt's [discussion brief](core-dev-brief.md) remains unsent. Its receipt cases now feed the [#907 draft](outreach/execution-apis-907-receipts.md). [ACDE #251 on 17 December](https://github.com/ethereum/pm/issues/2336) also took place. The [19 December update](pq-roadmap-dec-2026.md#19-december-update) covers it. [ACDT #108 on 21 December](https://github.com/ethereum/pm/issues/2348), [ACDC #194 on 22 December](https://github.com/ethereum/pm/issues/2346) and [ACDE #252](https://github.com/ethereum/pm/issues/2353) follow. ACDE #251 moved ACDE #252 to 29 December, and the pm issue still says 31 December. Recheck their agendas before relying on them.

For each later study, add a dated index row with the decision, source links, network or code revision and evidence status. Keep superseded observations dated. Avoid silently updating an old result to a new fork.

**Scope.** Three Claude Opus 5.5 research passes covered architecture, Ethereum and competitors. I reconciled their findings against pinned sources and read-only chain observations. All assets discussed here are for testing. Study 12 includes one user faucet claim and two live devnet payments. No production releases or existing wallet changes were made.
