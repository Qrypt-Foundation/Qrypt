# Same-address migration: leanSPHINCS to Falcon

Experimental only. Nothing here has had a security review. Every key is public test material derived from a fixed label, so **never fund a fixture address**.

[MigratingAccount.yul](MigratingAccount.yul) is a new account design that starts on a leanSPHINCS key and switches to a Falcon-512 key in place. The address and the runtime code stay the same, and only storage slot 0 changes. [generate.ts](generate.ts) builds a `QRYPT_CASE` for the existing [QryptFirstPayment.cs](../nethermind/QryptFirstPayment.cs) harness. The failedRotation case checks an included payment-authorized transaction whose management frame fails.

## Design

- **Identity.** The initcode is `INIT || leanPk`, deployed through the pinned CREATE2 deployer with salt `keccak256(leanPk)`. The runtime ends with the 32-byte lean public key. There is no factory, proxy or shared implementation to deploy first. The only external code is the CREATE2 deployer and two verifiers, each pinned by code hash in the generator and by address in a PUSH20:
  - leanSPHINCS `0x6965c62a…4f76`, the code already on Daisugi, taken from `historical.json`, keccak `0xcb1899cf…`. The account calls it byte for byte as the historical Daisugi lean account does.
  - Falcon `0x1a6b5134…269a`, the verifier from `deployments/701563864.json`, keccak `0x82466807…` (checked in `control.ts`).
- **Mode.** Slot 0 is `keccak256(nttFalconKey)`. Zero means lean mode: the VERIFY frame takes no data and a 7740-byte lean signature over the sig hash. Non-zero means Falcon mode: the VERIFY frame takes the 1024-byte key witness and a 1064-byte Falcon signature, the same format as the compact Falcon account. No code path writes zero, so once the account migrates, the lean key can no longer authorize anything.
- **Migration.** `setFalconKey(bytes nttKey, bytes falconSig)` only accepts calls from the account itself, so it needs a SENDER frame approved by the current key. In the migration transaction, the lean key signs the sig hash, and that hash covers the SENDER frame's calldata, including the new key. The call also requires a **new-key proof**: a Falcon signature by the new key over
  `keccak256(abi.encode(keccak256("QryptFalconKey(uint256 chainId,address account,bytes32 previous,bytes32 next)"), chainid, account, previous, next))`.
  Because of that proof, the account cannot be moved to a key nobody can sign with, such as a typo or a wrong encoding. The proof cannot be replayed on another chain, against another account, or from another starting commitment. The same function rotates Falcon keys later, with `previous` set to the current commitment.
- **ERC-1271.** In lean mode the account accepts a 7740-byte lean signature. In Falcon mode it accepts `falconSig || nttKey`. Each mode rejects the other's format.

## Scenario the harness runs

Address `0x4a9BB48B2D7a5Aedba006a576Ec1b77F00C463a0`, runtime hash `0xad6727b7…5d80`, 899 code bytes.

| Step | Nonce | Expect |
|---|---|---|
| wrong-chain, altered-payment | 0 | rejected |
| first: CREATE2 + lean VERIFY + pay | 0 | first payment, also with one wei and value-only funding |
| replay, then repeat | 0, 2 | nonce rejection, then a send |
| falcon-before-migration | 3 | VERIFY reverts |
| bad-possession | 3 | included with failed management frame, previous key retained |
| migrate: lean VERIFY + `setFalconKey` | 4 | `rotate`: ERC-1271 flips from the lean proof to the Falcon proof |
| old-lean-key | 5 | VERIFY reverts |
| stranger-falcon-key | 5 | VERIFY reverts: the witness does not match the commitment |
| new-falcon-key, new-falcon-repeat | 5, 6 | sends |

Before every send, the harness checks that the runtime hash is unchanged. The `predeployed` scenario lets a third party publish the creation frame first and then sends with nonces 1 and 2.

## Commands

From the repository root, run `./spikes/first-payment/run.sh --experiments` with the [suite prerequisites](../README.md). This compiles the verifier and account and runs the transaction processor and gas-budget filter.

## Verification

The pinned Nethermind fixture exercised deployment, approval, ERC-1271 and the key transition. The first payment used 215,087 creation gas and 83,180 verification gas against frame limits of 260,000 and 110,000. The separate 450,000 execution allowance covers the management frame. The 340,000 Falcon verification allowance exceeds the client's generic 300,000 work budget. No public transaction used this account.

## Risks and limits

- **A failed migration still costs a fee.** Lean VERIFY approves without looking at the SENDER frame. If the new-key proof is wrong, the transaction is included, the fee and nonce are spent, `setFalconKey` reverts, and the account stays in lean mode. That is safe but not free. The generator signs the outer transaction using the lean key. A wallet should preflight the new key proof independently before signing. Rejecting a bad proof in VERIFY would require reading another frame's calldata or a second signature entry from the validation code. That is possible in principle but untested on this client, in this experiment.
- **The lean key is fully trusted until migration.** Anyone holding it can migrate to a key they control. Migration does not defend against an already compromised lean key. It only removes the lean key from use afterwards.
- **Proof replay is limited, not impossible.** The proof is public once included. It only helps someone who can already make the account call itself on the same chain, at the same account and previous commitment.
- **The address is tied to this exact bytecode.** It depends on the template, the compiler settings and both verifier addresses. Changing any of them moves every address derived from a lean key. An account funded before deployment is safe only if this exact template is published.
- **App signatures.** The migration fixture uses raw app digests. Carry the custom account’s account- and chain-bound wrapping into any integrated design before supporting external app requests.
- **No way back, no recovery.** Losing the Falcon key after migration loses the account.
- **Migration is not historical.** This is a new account. The Daisugi lean accounts behind the historical factory and proxy cannot migrate, because their implementation has no storage path.
- Opcodes and parameters follow Nethermind af50ed1917, the Daisugi devnet build. Local transactions use chain 31337, and nothing is sent to an RPC.
