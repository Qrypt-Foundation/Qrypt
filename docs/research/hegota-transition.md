# Hegotá devnet-0 transition

[Research index](README.md) · 15 December 2026 IST · Experimental test ETH only

## Network identity and evidence

The [operator configuration](https://github.com/ethpandaops/hegota-devnets/tree/7a37676bf9506939c377f4cfefbcde9575bde2dd/network-configs/devnet-0/metadata) and [service list](https://github.com/ethpandaops/hegota-devnets/blob/7a37676bf9506939c377f4cfefbcde9575bde2dd/kubernetes/devnet-0/homepage/values.yaml) identify the new network. [ACDT 107](https://forkcast.org/artifacts/acdt/2026-12-14_107/notes.json) records the launch. The [Daisugi retirement commit](https://github.com/ethpandaops/daisugi-devnets/commit/4501c56a6218f8cdd2cdb74c7e8ab99224e66008) removed its inventory and archived its services.

| Check | Result |
| --- | --- |
| Chain | 705632405 (0x2a0f1895) |
| Genesis | `0x5007c225d6a8656c8d3e01ec3cfa9823490b8df1f5e3835999162d7bfc48a758` |
| Availability | Observed head 2998, finalized 2933 and a later head 3046 on 14 December UTC |
| Access | [RPC](https://rpc.hegota-devnet-0.ethpandaops.io), [faucet](https://faucet.hegota-devnet-0.ethpandaops.io/), [Dora](https://dora.hegota-devnet-0.ethpandaops.io/) |
| Proof | Native verifier 0x81a3, 36-byte public key, 5,646-byte signature, 21,300 execution gas including warm access |
| Qrypt payments | [First payment](https://www.qrypt.money/inspect?network=hegota&tx=0x418d3208675ca6dec56011bf4c0a9ba2d702c2ad57e969c0a1fd0ebf4d36edd3) in block 3124: deploys the account, pays 0.000001 test ETH, 4 frames, 699,766 gas, self-paid. [Repeat payment](https://www.qrypt.money/inspect?network=hegota&tx=0x58b791ba74e7135cd36259ce9f7b20fc3c30b68df5e038534e48954a583f561b) in block 3129: 3 frames, 385,184 gas. Both sent by `scripts/hegota-canary.ts` from a disposable key on 15 December IST. |
| Public example | [Block 3000 payment](https://www.qrypt.money/inspect?network=hegota&tx=0x4188cdb635b23552cb5921013a273adb0d5c7f061dcebe49e310e491f3a3e7a8) from another participant. Rebuilt hash, checked proof, rejected a nonce mutation and matched the canonical receipt. |

Run `pnpm test:hegota:live` for the [read-only check](../../scripts/check-hegota-live.ts). It pins the genesis and deterministic deployer, checks freshness and uses [Qrypt’s codec](../../packages/protocol/src/hegota.ts) to reconstruct the transaction because the upstream disables raw-transaction lookup. The [wallet](../../app/src/lib/hegota/driver.ts) checks account code and nonce before signing. Hegotá’s transaction ID commits separately to the signing digest and proof hashes. Hashing the raw bytes as on Daisugi gives the wrong ID.

## Wallet and trust boundaries

Open [the wallet](https://www.qrypt.money/app). Generate a fresh key, export and reopen the encrypted backup, then use the faucet before activation. The [faucet configuration](https://github.com/ethpandaops/hegota-devnets/blob/7a37676bf9506939c377f4cfefbcde9575bde2dd/kubernetes/devnet-0/faucet/values.yaml) enables human verification. Only disposable devnet funds belong here. The backup contains a signature count snapshot and the derived address. Counters cannot track another device or an older backup. Sign from a single device. The [browser signer](../../packages/lean/hegota/README.md) is experimental, unaudited and has no constant-time guarantee.

The public RPC answered the website's preflight without an allow-origin header. The [web relay](../../app/api/hegota.ts) accepts a fixed subset of methods and sends to one upstream. The extension contacts that upstream directly with host permission. Neither route needs an operator key. RPC responses remain a trust assumption. The website depends on the relay. A transaction with an uncertain submission stays pending to avoid an accidental duplicate. Check its hash before retrying.

This release covers native test ETH. Daisugi USDC, tEUR, swaps, gas sponsorship, key rotation, cloud recovery and ERC-1271 message approvals have no equivalent deployment in this profile. App connections and test ETH approvals are separate from message signatures. Do not point the old deployment manifest at this chain. Changes to signature size, verifier, bytecode or transaction format require a new profile and fresh validation. The proposed 160-bit parameters discussed in ACDT 107 are outside this revision.

## Reproduction

- `pnpm test:hegota` runs signer and encoding vectors. `pnpm test:hegota:client` runs the pinned [reference client](../../spikes/hegota-client/README.md). A reference block does not establish public admission.
- `pnpm test:hegota:wallet` builds both browser surfaces and exercises local test keys with intercepted RPC responses. `pnpm test:inspect` also makes read-only public requests.
- `pnpm exec tsx scripts/hegota-canary.ts` prepares disposable local test keys and reports the address and funding requirement. Its private files under the ignored `.qpay/hegota-0-canary-v1` directory are unencrypted and for test use only. Only the explicit `--first-payment` flag attempts one self-paid activation and transfer of 0.000001 test ETH to a second disposable address. `--repeat` sends one more transfer from the deployed account. Running without a flag checks both receipts. Never fund a fixture key.
- `pnpm test:daisugi:archive` checks the [historical evidence](daisugi-archive/README.md) without a node. The archive preserves selected public observations. Its state reads lack Merkle proofs.

## Daisugi accounts

Use [Daisugi backups](https://www.qrypt.money/app?profile=daisugi) or [Falcon archive](https://www.qrypt.money/app?profile=falcon) on the original device and origin. Retain encrypted files separately from their passwords. Addresses, balances, transaction signatures and key permissions do not move across genesis blocks. An archived local key may have been rotated. Local verification cannot establish its current authority.
