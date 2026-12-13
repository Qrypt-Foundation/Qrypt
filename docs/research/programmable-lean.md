# 15 · Can Qrypt use leanSPHINCS alone?

[Research index](README.md) · [Run the experiments](../../spikes/first-payment/README.md) · 13 December 2026

**Yes for the next devnet wallet prototype.** The custom lean-only account kept the two product capabilities that originally favored Falcon. It rotated its key and verified app signatures under ERC-1271. A second prototype shows why we might still want a path out of a single signature scheme. The migration capability costs more at activation and changes which nodes can admit the transaction.

Use the custom account as the starting point for new test wallets. Keep the migration contract as an interoperability experiment. Do not change existing accounts or expose the new rotation control with real funds. The custom account accepts a nonzero replacement key without first checking that its owner can sign. A typo can permanently lock it.

## 1 · A programmable lean-only account

The [512-byte contract](../../spikes/first-payment/custom/LeanAccount.yul) uses the Daisugi verifier and the existing deterministic deployer. The original public key is in the code. A self-call sets an override in storage. The address and runtime hash stay fixed. This is a new account type, separate from the [already deployed accounts](live-payments.md).

- The first payment created the account, verified its signature and transferred 0.01 local test ETH. The next payment omitted creation. Wrong chain, wrong key, changed amount, short signature, twelve signature mutations and a stale transaction were rejected.
- After rotation, the previous key could neither pay nor authenticate an app request. The replacement could do both. A call from an unrelated address could not rotate the key.
- [ERC-1271](https://eips.ethereum.org/EIPS/eip-1271) application signatures cover a Qrypt-specific tag, chain ID, account address and app digest. The [Anvil test](../../spikes/first-payment/custom/check.ts) installed the same code and key at a second address. It rejected the first account's proof. A signer must implement the wrapping to use this profile. This is not a full dapp integration.
- In the low-funds test, deployment persisted even when the transfer failed. A top-up and a rebuilt payment succeeded. When another sender predeployed the account, the stale nonce-0 envelope failed and the nonce-1 replacement worked.

## 2 · Can we keep the address when the algorithm changes?

The [899-byte migration account](../../spikes/first-payment/migration/MigratingAccount.yul) starts on leanSPHINCS. The current key signs the change and the incoming Falcon key proves possession for this chain, account, previous commitment and next commitment. Both verifier addresses are fixed in the code. The account stores the new key commitment.

The test rejected Falcon before the transition. Afterward, it rejected the old lean key and an unrelated Falcon key, accepted two payments with the replacement key, and changed which ERC-1271 proof worked. The harness derived the sender from each raw envelope and compared the account runtime hash after execution. No assets were transferred to a replacement account.

**The failed transition is the strongest demo for client developers.** We changed one byte of the incoming Falcon proof and signed the resulting transaction correctly with the active lean key. Validation succeeded. The final frame failed, consumed a nonce and charged 547,563 gas overall. The account stayed on lean. The old app proof still worked, the new app proof failed, and the old key could authorize the corrected transaction at nonce 4. That valid transition used 569,119 gas. These are local receipt values and can vary with Falcon signatures. A wallet should verify the incoming proof before authorizing the transaction and read the resulting key state before discarding any backup.

This is a one-way transition between two specific verifiers. The original NiceTry-style account lacks this mechanism. The migration prototype accepts raw app digests, so an integrated wallet should adopt the account-bound wrapping from the custom contract. Neither design provides recovery after losing the active key. The original identity and deployment inputs must survive a backup restore independently of the active key.

## 3 · What counts as feasible?

| Profile | First validation work | First receipt gas | Repeat receipt gas | Account code |
|---|---:|---:|---:|---:|
| Original lean | 180,100 | 324,965 | 322,730 | 77 bytes |
| Custom lean | 272,500 | 369,238 | 322,730 | 512 bytes |
| Migration account, before switch | 370,100 | 453,092 | 322,730 | 899 bytes |

The [captured output](../../spikes/first-payment/experiments.txt) includes the expected failure cases. These numbers come from the same [local processor suite](../../spikes/first-payment/nethermind/QryptFirstPayment.cs). The first payment costs 44,273 more gas for custom lean than for the original proxy. The repeat payment has the same measured receipt gas. The additional room under the default 300,000 work limit is 27,500 for custom lean. Adding another feature requires remeasuring the deployed bytes and the first-spend budget.

The [budget test](../../spikes/first-payment/nethermind/QryptBudget.cs) runs the [client's gas filter](https://github.com/NethermindEth/nethermind/blob/af50ed19171295395ea12513f6d9464b782f4c5a/src/Nethermind/Nethermind.TxPool/Filters/FrameTxVerifyGasFilter.cs) on signed envelopes. The [default](https://github.com/NethermindEth/nethermind/blob/af50ed19171295395ea12513f6d9464b782f4c5a/src/Nethermind/Nethermind.TxPool/TxPoolConfig.cs#L12-L30) is 300,000 work gas. The Daisugi test configuration uses 500,000. State gas has its own limit. The default rejects migration-account activation and the subsequent Falcon payment with 340,100 declared work. Check the target network's post-switch policy **before** authorizing migration. A successful switch can leave a wallet with a new signing key whose payments a node refuses.

These are local results on chain 31337 with the pinned Daisugi-era Nethermind revision. No new contract was deployed publicly. The gas filter covers only one part of node policy. No faucet, public inclusion or mobile signing result from another account type transfers automatically to these accounts.

## Reproducibility

Run `./spikes/first-payment/run.sh --experiments` from the root. On Apple Silicon, add `--temporary-sdk` if .NET 10 is unavailable. The clean run passed 35 EthLib vectors, one local signing-policy test, 26 transaction-processor scenarios and one pool test covering 24 envelopes at both settings. The optional [same-key cross-account check](../../spikes/first-payment/custom/check.ts) ran separately on Anvil. No production credentials or faucet funds are needed.

For security and portability, read [the design review](lean-security.md) and [the incompatible profile test](lean-profiles.md). The usage accounting test demonstrates why restoring an old backup is unsafe without a way to reconcile the key's prior use. Treat the new-key possession check and a restore drill as prerequisites for exposing rotation outside the lab.
