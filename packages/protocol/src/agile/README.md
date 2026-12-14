# Agile account profile: leanSPHINCS, then Falcon-512

Experimental. This is the same-address migration account from [spikes/first-payment/migration](../../../../spikes/first-payment/migration/README.md), packaged for a wallet. Nobody has reviewed its security. It has been tested only in the local Nethermind processor suite and has never been deployed publicly. All keys in the examples are public test material, so **never fund an example address**.

The module is offline only. It does not call RPC, store keys, sign or broadcast anything. The caller reads chain state, holds the keys and decides what to send.

## Scope

- **New accounts only.** The profile id is `qrypt-agile-lean-falcon-v0`. Deployed Qrypt wallets (the Daisugi lean proxy, the Falcon accounts and the custom lean account) cannot change scheme. `readState` throws on any code other than this template at this address, so the module never builds a transaction for them.
- **The address is tied to these exact bytes.** [template.ts](template.ts) holds the initcode compiled from `MigratingAccount.yul` with solc 0.8.30 (optimizer on, runs 1, cancun). Importing [profile.ts](profile.ts) throws unless its keccak is `0x8cc5cef6…9d4d`. If you change the template, the compiler settings or either verifier address, every address moves. Any such change needs a new profile id.
- **Pinned external code.** The CREATE2 deployer `0x4e59…956C`, the leanSPHINCS verifier `0x6965…4f76` (code hash `0xcb18…7aa9`) and the Falcon verifier `0x1a6b…269a` (code hash `0x8246…fcf0`). The account works only on a chain where all three exist with those hashes. The wallet must check that.

## Interface

Import from `agile/index.ts`. [example.ts](example.ts) is separate because it bundles test signers.

| Call | Purpose |
|---|---|
| `agileIdentity(leanPublicKey, chainId)` | Derives the salt `keccak(leanPk)`, the initcode, the address, the runtime and the runtime hash. The address does not depend on the chain. |
| `readState(id, {chainId, code, keyCommitment, nonce})` | Returns `undeployed`, `lean` or `falcon` (with its commitment). Throws on the wrong chain, foreign or legacy code, or an inconsistent state. `keyCommitmentCall` is the `eth_call` data. |
| `requireActiveKey(id, state, key)` | Refuses a key the state does not accept. After migration this always refuses the lean key. |
| `buildSpend(id, state, key, spend, maxFeePerGas)` | Builds a send or an atomic call batch. The CREATE2 frame is added only when the account is `undeployed`, so a third party's predeploy is handled. |
| `keyProofRequest(id, state, incomingNttKey)` | Returns the digest the incoming Falcon key must sign: `keccak(abi.encode(typehash, chainId, account, previous, next))`. |
| `checkKeyProof(id, state, incomingNttKey, signature)` | Verifies possession offline and returns a proof object. `buildKeyChange` accepts only objects created here. |
| `buildKeyChange(id, state, key, proof, maxFeePerGas)` | Migration (lean to Falcon) or rotation (Falcon to Falcon). The currently active key signs it. |
| `attachSignature(prepared, signature)` | Verifies the signature offline against the prepared key and digest, then returns `{tx, raw}`. |
| `confirmKeyChange(prepared, freshState)` | Checks the expected nonce and key commitment. An advanced nonce alone cannot establish which transaction consumed it. |
| `appSignature(...)`, `isValidSignatureCall(...)` | ERC-1271 bytes: the 7740-byte lean signature, or `falconSig ‖ nttKey` after migration. |
| `restoreRequirements(id, state)`, `checkRestore(bundle, observation, key)` | Lists what a backup needs and checks a restore against the chain. |
| `nttKey`, `coefficientKey`, `falconCommitment`, `verifyFalcon` | Converts Falcon keys between `FalconSigner.publicKeyCoeffs` and the NTT domain. Runs the same check as `QryptFalconVerifier`. |

Each `PreparedTx` carries the unsigned `tx`, the `digest` to sign, the expected state after success and a `review`. The review has a title, lines, warnings and an `irreversible` flag. Show the review before signing.

## Rules enforced

1. **Signature switching follows the chain.** `undeployed` and `lean` accept only the lean key in the code. `falcon` accepts only the Falcon key whose `keccak` equals slot 0, and that key goes into the VERIFY frame as a witness. No code path in the contract writes zero, so the switch is one-way.
2. **Proof of possession before the fee.** The contract checks the new key's proof only inside the SENDER frame. By then the fee and the nonce are already spent. The module therefore builds a key change only from a proof that `checkKeyProof` verified for this chain, this account and the current commitment. It refuses forged objects and proofs made from another starting key.
3. **No key change before activation.** The first transaction must be a payment.
4. **Restore needs two things.** A backup must hold the identity (profile, chain, lean public key, address) and the currently active key. After migration, a Falcon key alone cannot find the account, and the lean key is refused. Keep the lean backup until `confirmKeyChange` returns `switched`. The lean key's signature count must also be reconciled. Restoring an old backup does not tell the wallet how many times the key has signed.

## Constraints

- **Admission.** Falcon-mode transactions declare 340,100 VERIFY work. That exceeds Nethermind's 300,000 default, though Daisugi's test configuration allows 500,000. Confirm the target network's policy before switching. A switched account whose payments nodes refuse is stuck.
- **A failed key change still costs gas.** Locally it cost 547,563 gas and spent the nonce. A valid switch used 569,119 gas.
- **No recovery.** If you lose the active Falcon key, you lose the account. Anyone who holds the lean key before migration can migrate the account to a key they control.
- **App signatures are raw digests.** The contract does not bind ERC-1271 digests to the account or the chain. Do not route external dapp requests to this profile until it adopts the account-bound wrapping from the custom lean account.
- **Gas limits** come from the local harness (Nethermind `af50ed1917`): create 260k, lean VERIFY 110k, Falcon VERIFY 340k, management 450k, transfer 80k. The wallet should apply its own fee cap.

## Demo

```ts
import { runAgileLifecycle, transcript } from "packages/protocol/src/agile/example"
const report = runAgileLifecycle() // ~3 s: public test keys, chain 31337, in-memory ledger
transcript(report)                 // deterministic: step names, outcomes, states, review titles
```

Steps: identity, first payment, Falcon before migration (refused), damaged possession proof (refused), proof for another chain (refused), migration, confirmation, old lean key (refused), stale lean envelope (rejected by the ledger), stranger Falcon key (refused), two Falcon payments, restore with the lean key (refused), restore with the Falcon key (accepted), restore without the identity (refused), and an existing wallet (refused). Every step carries its `review`, and each signed step also carries its `raw` envelope. Falcon signing is randomized, so `raw` bytes and the key change digest differ between runs. The transcript does not. Pass your own `signers` to drive it from another key source.

`OfflineLedger` restates the contract's rules in TypeScript. It is not an EVM. The Nethermind harness is what tested the contract.

## Tests

`node_modules/.bin/tsx scripts/check-agile.ts`. The script rebuilds the harness envelopes in [fixtures/harness-migration.json](fixtures/harness-migration.json) byte for byte: the first payment, the repeat, the migration and the Falcon payment. Running `generate.ts` offline produced that fixture, and its Falcon signatures are fresh rather than the recorded run's. The script also replays the envelopes through the ledger and covers the state checks, refusals, possession proofs, restore checks and the demo lifecycle.
