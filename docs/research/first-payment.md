# First payment with Qrypt offline

[Research index](README.md) · 13 December 2026 · Current 90-day plan · [Local prototypes and latest findings](feasibility.md)

**The first demonstration starts with a fresh browser profile and Qrypt’s servers blocked.** An Ethereum developer creates a wallet, receives Daisugi test ETH directly from the public faucet and sends some of it to a second address. A second developer can reproduce the result without our credentials.

This supersedes the sequencing in the [earlier demo proposal](demo.md). Direct faucet funding is the default for new accounts. Existing Daisugi accounts retain their address, keys, backups and supported flows. A separate account design is in scope for the next compatible Ethereum devnet. The 90-day deliverables are a working wallet and independently runnable tests.

## What counts as offline

Use an installed extension or a locally served static build with no existing seed, account, cookies, starter tokens or operator credentials. Block Qrypt hosting, onboarding, sponsorship, recovery and push from the start. Allow a public RPC, the public faucet and its human verification. Chain contracts already deployed and pinned are explicit prerequisites. No operator transaction, pre-funded helper account, private relay or hidden second wallet can be required. This demonstrates independence from Qrypt services. It still depends on network availability.

Use native test ETH for the first payment. Show the exact recipient amount, maximum network cost and activation cost before signing. Target **one user authorization and one included transaction** for activation and payment. If this fails, report the failing stage and keep simpler demonstrations labeled separately.

## A constraint that changes the design

The [actual Qrypt deployment](https://explorer.daisugi.fyi/tx/0x2c9bcb54805292f941eaa96844469697082902150001b2017ec5a4a243ec3961) in block 175113 used **881,521 execution gas** for frame 1 alone. That frame ran after the operator approved payment. Putting it before the user's approval changes the admission calculation.

- Read `eth_getTransactionByHash` and `eth_getTransactionReceipt` on [Daisugi](https://rpc.daisugi-devnet-0.ethpandaops.io). In zero-based frame 1, the CREATE2 deployer received the salt and matching [account initcode](../../deployments/701563864.json). The declared limit was `0x1e8480` and usage was `0xd7371`. The demo account had no code at 175112 and code at 175113.
- [Nethermind at the network revision](https://github.com/NethermindEth/nethermind/blob/af50ed19171295395ea12513f6d9464b782f4c5a/src/Nethermind/Nethermind.Core/FrameTxValidation.cs#L309-L330) sums declared execution limits across the recognized validation prefix plus signature work. The [prefix can include deployment](https://github.com/NethermindEth/nethermind/blob/af50ed19171295395ea12513f6d9464b782f4c5a/src/Nethermind/Nethermind.Core/FrameTxValidation.cs#L489-L500). The [pool filter](https://github.com/NethermindEth/nethermind/blob/af50ed19171295395ea12513f6d9464b782f4c5a/src/Nethermind/Nethermind.TxPool/Filters/FrameTxVerifyGasFilter.cs#L35-L46) applies the configured ceiling. The [recorded Daisugi limit](../architecture.md#L65) is 500,000. These are public admission rules for this profile.
- Keeping the [current 420,000 Falcon allowance](../../packages/frametx/src/wallet.ts) and [100 signature charge](../../spikes/daisugi/RESULTS.md) leaves **79,900** for deployment in a self-paying transaction. Even actual deployment alone exceeded the full ceiling. A smaller declaration cannot make that code fit. The limit must be reconfirmed for any new client build.

**First experiment after approval.** Test the existing deployed account paying its own ETH with the sponsor blocked. This isolates signature scope, nonce, fee calculation and public RPC submission. A successful result is a control. It cannot satisfy the fresh-account demonstration.

**Leading candidate for new Daisugi accounts.** Assess a small deterministic proxy with a commitment to the initial key and pinned, immutable shared verification logic. Supply the public key as a witness and validate it against the commitment, avoiding [33 writes at creation](../../contracts/src/QryptAccount.yul). Measure the total declared prefix including the witness check. Investigate rotation, storage, dependency restrictions and signature compatibility before adopting it. [APPROVE permits preserved address context](https://github.com/NethermindEth/nethermind/blob/af50ed19171295395ea12513f6d9464b782f4c5a/src/Nethermind/Nethermind.Evm/Instructions/EvmInstructions.FrameTx.cs#L39-L49) and [the tracer constrains creation and writes](https://github.com/NethermindEth/nethermind/blob/af50ed19171295395ea12513f6d9464b782f4c5a/src/Nethermind/Nethermind.Evm/Tracing/FrameTxValidationTracer.cs#L219-L305). Neither fact proves this design will pass admission.

**Alternative.** Compare a compact native leanSPHINCS account following the [NiceTry precedent](faucet.md). Require a documented signer profile, independently reproducible address and self-pay, and an explicit recovery design. Choose the simplest publicly admitted path that passes the same tests. Do not switch existing keys or promise identical addresses across profiles. If neither path works, publish the measured blocker and keep the first-payment target open.

## Milestones from implementation approval

| Window | Proposed work | Exit criterion |
|---|---|---|
| Days 1–7 | Preserve Daisugi observations. Confirm chain, genesis, factory, verifier and RPC. Isolate self-pay. Compare compact deployment budgets in a controlled environment. | A per-frame gas record, an explicit dependency list and a reason to choose or reject each candidate. No user funding instructions until activation is proven with disposable test accounts. |
| Days 8–21 | Demonstrate the selected design with a fresh disposable account. Predict locally, fund via the official faucet, activate, verify and pay. Repeat with a second transfer. | Direct public inclusion, expected runtime and key binding, correct recipient delta, native fee reconciled, no USDC or sponsor. Second send skips deployment. |
| Days 22–35 | Make faucet funding the default for new accounts. Show awaiting funds, ready to activate, pending, paid and recoverable failure states. Test restore before first spend and again after activation. | A tester can close the wallet immediately after funding, restore the same address on a clean device and pay. Existing Daisugi users reopen unchanged. |
| Days 36–60 | Package deterministic test cases, retain the [partial failure pair](daisugi-evidence.md), and add one independent wallet or client reproduction. | A second developer runs the cases without Qrypt secrets. Every failure identifies the stage, balance effects and whether a retry is safe. |
| Days 61–90 | Confirm the next [network profile](protocol.md), prototype a separately versioned account there and rerun the same intent. Seek a second independent reproduction and an external test adopter. | Deliver a working wallet demo and reusable suite. Record which results were public, local or unavailable. Treat external adoption as a separate outcome. |

## Tests another team should own

| Case | Required result |
|---|---|
| Operator outage from first launch | Clean profile and blocked Qrypt origins. No required Qrypt API calls, cosignatures, or recovery uploads. Public RPC and faucet listed explicitly. |
| Funding and activation | Address before funding equals account after deployment. Check code before and after the faucet claim, native balance, payer, nonce, receipt, recipient and actual fee. Check the first outgoing transfer separately from the claim. |
| Restore before deployment | Recompute the original address using the original profile, factory, initcode and key. Current [restore](../../app/src/lib/keys.ts#L11-L18) reads deployed code and [server authentication](../../app/api/_account-auth.ts) uses ERC-1271. A new path must verify an offline backup before funds arrive. Never treat empty code alone as proof of control. |
| Deployment race and wrong chain | Check genesis, expected code and key before signing. Rebuild for an already activated matching account. Stop on unknown code, key or network. Never auto-create a replacement address. |
| Low balance, rejected signature, lost response | Block signing when the balance cannot cover value and maximum fees, preserve funds on rejected admission and reconcile a pending hash with the nonce and chain before allowing another payment. |
| Payment fails after deployment | Inspect deployment, native fee and recipient state separately. A failed transfer can still leave a deployed account. Recompute the next transaction from observed state. |
| Existing Daisugi account | Select its original profile, retain stored address and backup format, check current key, and verify existing sponsored flows with services enabled. No automatic migration or forced re-funding. |
| Network or faucet unavailable | Show the exact dependency and preserve the address. A local replay can validate wallet behavior. Only a successful public claim and spend count as the live demonstration. |

**Independent test package.** Include a pinned network description, public contract hashes, disposable local test data, expected pre-state and post-state, transaction decoding notes, a redacted network trace and a clean-machine guide. Keep automated funding deterministic on a local network. Make the live faucet check manual, respecting its operator rules. Publish no personal backups, live credentials or reusable secrets.

## Decision after the first week

Choose a candidate for the live test only after a compact account has a credible gas budget, a working activation and restore path in local tests, and a named fallback if Daisugi disappears. Existing Qrypt accounts remain on their original profile throughout. If the next network is delayed, use the independent suite and report the public-network gap explicitly. No live test, deployment or publication is authorized by this plan.
