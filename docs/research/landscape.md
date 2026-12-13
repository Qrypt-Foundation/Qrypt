# Where another wallet would repeat existing work

[Research index](README.md) · 13 December 2026

**The opportunity is to demonstrate continuity across account changes.** Qrypt already spans account creation, a payer, applications and recovery. Each has a different definition of success. The clearest real user signal so far is the [faucet incident](faucet.md). There is no customer demand dataset or partner commitment here.

## Evidence of need

[EF guidance](https://pq.ethereum.org/for-you/) asks builders to examine signature dependencies and develop migration experiences. The [Ethereum chain analysis](https://github.com/ethereum/pq-chain-analysis/blob/main/REPORT.md) found an alternative authorization path in just 34 of 346 manually studied large applications in its selected population. Its sample uses historical activity, with manual classification and bytecode heuristics. It does not estimate the share of all apps accessible to Qrypt. Even an ERC-1271 branch can impose a fixed signature length. Test a real 1,064-byte signature against the specific route.

The [frame transaction breakout](https://ethereum-magicians.org/t/frame-transaction-breakout-8-nov-17-2026/30274), [simulation proposal](https://github.com/ethereum/execution-apis/pull/894), [receipt work](https://github.com/ethereum/execution-apis/pull/907) and [tracing work](https://github.com/ethereum/execution-apis/pull/909) make failure reporting a timely subject for core developers. An open discussion shows uncertainty. It gives no promise of acceptance.

## Direct overlaps

| Reference and evidence level | Already demonstrated or proposed | A question Qrypt could answer |
|---|---|---|
| [NiceTry](faucet.md), distributed code and two on-chain account observations | Native SPHINCS wallet, deferred activation | Can a user receive, recover and spend when deployment services disappear? |
| [pq-frames](https://github.com/rahul-kothari/pq-frames), published proof of concept | Permit2, PROOF frames and third-party gas | Which permissions and fees survive a partial failure or rotation? |
| [PQAI Accounts](https://github.com/ethlabs-org/PQAI-Accounts), [Kohaku](https://github.com/ethereum/kohaku/blob/80ab3b587178514f931dc367f341c73da928410b/packages/pq-account/README.md), research code | Emergency modes, hash-based accounts and hybrid authorization | Which old signer, recovery, sponsor or app paths are still usable after a transition? |
| [Kernel-based experiment](https://github.com/krzysu/pq-wallet), [Quantum](https://docs.quantum.phd/wallet/overview), project claims | PQ validators within modular smart wallets | Can a second wallet run our examples and disagree with a result? Check upgrade and fallback paths independently. |
| [PQ chain lookup](https://ethereum.github.io/pq-chain-analysis/), [PQbeat](https://github.com/ZKNoxHQ/PQbeat), [Walletbeat](https://beta.walletbeat.eth.link/docs/features/) | Exposure inventories and wallet assessments | Link static findings to executable examples with a version, failure reason and user-visible consequence. Reuse their classifications. |
| [Spamoor](https://github.com/ethpandaops/spamoor/pull/335), [Dora](https://github.com/ethpandaops/dora/pull/855), upstream development | Transaction generation and explorer work | Supply wallet intent, expected state and fee evidence to existing tools. A new explorer alone adds little. |

[Framecraft](https://ethglobal.com/showcase/framecraft-q9pmk), [Nainokot](https://ethglobal.com/showcase/nainokot-wallet-wp83y), [Leafguard](https://ethglobal.com/showcase/leafguard-5j8my), [Wave](https://ethglobal.com/showcase/wave-cdp8z), [QDay](https://ethglobal.com/showcase/qday-8p01o) and [Qraft](https://ethglobal.com/showcase/qraft-87601) describe adjacent work in Falcon and passkeys, batches, guardians, agent limits, hardware and privacy. These are self-reported hackathon submissions. Novelty needs a narrower claim than any one of those features.

## Ideas worth borrowing across ecosystems

| Source | Principle | Qrypt experiment and failure case |
|---|---|---|
| [Quantus](https://www.quantus.com/wallet/) and [Bitcoin Bitkey](https://support.bitkey.world/hc/en-us/articles/18802027341460-Why-is-there-a-security-delay-during-the-Delay-Notify-recovery-process) | Separate devices and delayed recovery give an owner time to intervene. Quantus operates in its own chain context. | Lose device A, cancel from B, and verify exactly when an old backup stops working. A delay adds little if every notification depends on A. |
| [Starknet Cartridge](https://docs.cartridge.gg/controller/overview) and [Coinbase Spend Permissions](https://github.com/coinbase/spend-permissions) | Program permissions by action or budget | A subscription survives planned rotation only with explicit consent. Check revocation while an action is queued. |
| [Stellar smart accounts](https://docs.openzeppelin.com/stellar-contracts/accounts/smart-account) | Different calls can have different authorization requirements | Permit a low-value payment while recovery and verifier updates require independent devices. Show who can modify that policy. |
| [Sui sponsored transactions](https://docs.sui.io/develop/transaction-payment/sponsor-txn) | Sender and gas owner have distinct responsibilities | Offer a second payer after refusal. Require a fresh authorization if the digest changes. Prevent double settlement after timeout. |
| [Solana Pay](https://solana.com/developers/docs/tools/solana-pay/overview) | Merchant references and settlement validation | Bind an invoice to chain, asset, receiver, amount and expiry. Reject wrong-network scans. Reconcile duplicates by invoice, even across retries. |
| [CoW signing schemes](https://docs.cow.fi/cow-protocol/reference/core/signing-schemes) and [Permit2](https://developers.uniswap.org/docs/protocols/permit2/concepts/signature-transfer) | Apps can support more than one route to authority | Compare contract signatures, prior approvals and pre-signing. Check what remains after key rotation. Do not equate a successful contract approval with typed signature support. |

## What could become a product

Start with open examples and a wallet people can inspect. Ask a client maintainer to reproduce one transaction, a wallet maintainer to predict a receipt, and an app maintainer to validate one login or authorization after rotation. Provide a minimal failing case they can keep. The next product is a release check for teams changing account code, signatures, recovery or payers. A hosted regression history or private integration review is a business hypothesis. Keep the cases portable and the expected results open.

The defensible asset would be repeated independent observations across forks and integrations, including failures and corrections. Another team can copy a screen immediately. It takes sustained work to maintain a trusted set of expected outcomes. If teams only use the cases once, contribute them upstream and keep the wallet demonstration small.
