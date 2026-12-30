# Hegotá devnet-0 transition

[Research index](README.md) · 15 December 2026 IST · Experimental test ETH only

**Upstream changes ahead (updated 19 December 2026).** EIP-8141 master already makes account v2 invalid, and Hegotá devnet-1 (cut 21 December, launch 21 to 23 December) regenerates every key and the genesis. Qrypt is moving every surface to devnet-1 with a hard switch, a 24-word recovery phrase and a custom account v3. See the [19 December update](pq-roadmap-dec-2026.md#19-december-update) and the decision records in [docs/adr](../adr/).

## Network identity and evidence

The [operator configuration](https://github.com/ethpandaops/hegota-devnets/tree/7a37676bf9506939c377f4cfefbcde9575bde2dd/network-configs/devnet-0/metadata) and [service list](https://github.com/ethpandaops/hegota-devnets/blob/7a37676bf9506939c377f4cfefbcde9575bde2dd/kubernetes/devnet-0/homepage/values.yaml) identify the new network. [ACDT 107](https://forkcast.org/artifacts/acdt/2026-12-14_107/notes.json) records the launch. The [Daisugi retirement commit](https://github.com/ethpandaops/daisugi-devnets/commit/4501c56a6218f8cdd2cdb74c7e8ab99224e66008) removed its inventory and archived its services.

| Check | Result |
| --- | --- |
| Chain | 705632405 (0x2a0f1895) |
| Status | Qrypt left devnet-0 for devnet-1 at the end of December 2026. The inspector links below stopped working then. Dora has the same transactions while devnet-0 runs |
| Genesis | `0x5007c225d6a8656c8d3e01ec3cfa9823490b8df1f5e3835999162d7bfc48a758` |
| Availability | Observed head 2998, finalized 2933 and a later head 3046 on 14 December UTC |
| Access | [RPC](https://rpc.hegota-devnet-0.ethpandaops.io), [faucet](https://faucet.hegota-devnet-0.ethpandaops.io/), [Dora](https://dora.hegota-devnet-0.ethpandaops.io/) |
| Proof | Native verifier 0x81a3, 36-byte public key, 5,646-byte signature, 21,300 execution gas including warm access |
| Qrypt payments | [First payment](https://www.qrypt.money/inspect?network=hegota&tx=0x418d3208675ca6dec56011bf4c0a9ba2d702c2ad57e969c0a1fd0ebf4d36edd3) in block 3124: deploys the account, pays 0.000001 test ETH, 4 frames, 699,766 gas, self-paid. [Repeat payment](https://www.qrypt.money/inspect?network=hegota&tx=0x58b791ba74e7135cd36259ce9f7b20fc3c30b68df5e038534e48954a583f561b) in block 3129: 3 frames, 385,184 gas. Both sent by `scripts/hegota-canary.ts` from a disposable key on 15 December IST. |
| Full port | Every wallet shape from a fresh account that held only test USDC, blocks 3339 to 3348. See [Full port](#full-port). |
| Public example | [Block 3000 payment](https://www.qrypt.money/inspect?network=hegota&tx=0x4188cdb635b23552cb5921013a273adb0d5c7f061dcebe49e310e491f3a3e7a8) from another participant. Rebuilt hash, checked proof, rejected a nonce mutation and matched the canonical receipt. |

Run `pnpm test:hegota:live` for the [read-only check](../../scripts/check-hegota-live.ts). It pins the genesis and deterministic deployer, checks freshness and uses [Qrypt’s codec](../../packages/protocol/src/hegota.ts) to reconstruct the transaction because the upstream disables raw-transaction lookup. The [wallet](../../app/src/lib/hegota/driver.ts) checks account code and nonce before signing. Hegotá’s transaction ID commits separately to the signing digest and proof hashes. Hashing the raw bytes as on Daisugi gives the wrong ID.

## Wallet and trust boundaries

Open [the wallet](https://www.qrypt.money/app). Generate a fresh key, then export and reopen the encrypted backup. Onboarding deploys the account and gives it 100 test USDC, so the faucet is needed only for test ETH. The [faucet configuration](https://github.com/ethpandaops/hegota-devnets/blob/7a37676bf9506939c377f4cfefbcde9575bde2dd/kubernetes/devnet-0/faucet/values.yaml) enables human verification. Only disposable devnet funds belong here. The backup contains a signature count snapshot and the derived address. Counters cannot track another device or an older backup. Sign from a single device. The [browser signer](../../packages/lean/hegota/README.md) is experimental, unaudited and has no constant-time guarantee.

The public RPC answered the website's preflight without an allow-origin header. The [web relay](../../app/api/hegota.ts) accepts a fixed subset of methods and sends to one upstream. The extension contacts that upstream directly with host permission. Neither route holds a key. The sponsor and onboarding APIs do, as described under [Full port](#full-port). RPC responses remain a trust assumption. The website depends on the relay. A transaction with an uncertain submission stays pending to avoid an accidental duplicate. Check its hash before retrying.

The first Hegotá release covered only self-paid test ETH. The [full port](#full-port) below brings back test USDC and tEUR, gas sponsorship, swaps, key rotation, passkey recovery and ERC-1271 message approvals. Do not point the Daisugi deployment manifest at this chain. Hegotá has its own, `deployments/705632405.json`. Changes to signature size, verifier, bytecode or transaction format require a new profile and fresh validation. The proposed 160-bit parameters discussed in ACDT 107 are outside this revision.

## Reproduction

- `pnpm test:hegota` runs signer and encoding vectors. At commit `28c689a`, `pnpm test:hegota:client` runs the [reference client](https://github.com/Qrypt-Foundation/Qrypt/blob/28c689a93ff2d602e0d2e16fe11f279a710749d3/spikes/hegota-client/README.md) that devnet-0 used. Later commits run devnet-1's, with `pnpm test:hegota:client:devnet1`. A reference block does not establish public admission.
- `pnpm test:hegota:wallet` builds both browser surfaces and exercises local test keys with intercepted RPC responses. `pnpm test:inspect` also makes read-only public requests.
- `pnpm exec tsx scripts/hegota-canary.ts` prepares disposable local test keys and reports the address and funding requirement. Its private files under the ignored `.qpay/hegota-0-canary-v1` directory are unencrypted and for test use only. Only the explicit `--first-payment` flag attempts one self-paid activation and transfer of 0.000001 test ETH to a second disposable address. `--repeat` sends one more transfer from the deployed account. Running without a flag checks both receipts. Never fund a fixture key.
- That suite also runs the 19 account v2 cases. `pnpm check:api` runs the sponsor, onboarding, relay, recovery and push handlers in-process against the live devnet. The browser suites in the [runbook](../runbook.md#run-the-checks) drive the real UI against it.
- [`p6-v2-shapes.ts`](https://github.com/Qrypt-Foundation/Qrypt/blob/28c689a93ff2d602e0d2e16fe11f279a710749d3/spikes/hegota-live/p6-v2-shapes.ts) sent every account v2 shape from a fresh key on devnet-0. On devnet-1, `pnpm exec tsx spikes/hegota-live/p8-v3-shapes.ts` sends every account v3 shape. It spends test ETH from the devnet keys under `.qpay/`.
- `pnpm test:daisugi:archive` checks the [historical evidence](daisugi-archive/README.md) without a node. The archive preserves selected public observations. Its state reads lack Merkle proofs.

## Full port

On 15 December IST every Daisugi wallet feature came back on Hegotá devnet-0 except the Falcon profile. The decisions and probes are logged in [`.audit/hegota-port.tsv`](../../.audit/hegota-port.tsv). A new account needs no ETH. It holds test USDC and pays its gas in test USDC through a sponsor. The wallet supports:

- test USDC and tEUR, sent and received, with a test-token mint,
- gas sponsorship repaid in test USDC,
- Uniswap v4 swaps as one atomic batch,
- key rotation at the same address,
- passkey cloud recovery,
- ERC-1271 message signing for dapps,
- payment push notifications and pay links,
- a one-tap move of ETH left at a key's v1 address to its new account.

Desktop and mobile use the same driver. The extension and dapp connection use the same design. A dapp signature request becomes an `approveHash` transaction, and connected `eth_sendTransaction` calls become sponsored SENDER frames. Both are live: the extension e2e paid a sponsored dapp tip in block 3699, and the popup dapp e2e signed and paid in block 3685.

### Account v2

The first release used a 79-byte v1 runtime with the key inlined, so it could not rotate or sign for dapps. [Account v2](https://github.com/Qrypt-Foundation/Qrypt/blob/28c689a93ff2d602e0d2e16fe11f279a710749d3/packages/protocol/src/hegota-account/README.md#account-v2) is a 280-byte hand-assembled runtime. Slot 0 holds the verifier and slot 1 the key hash. Approved hashes live in a mapping at slot 2. VERIFY checks HASCLAIM for the stored signer over the signing hash, then APPROVEs the frame's allowed scope. `rotate` can only be called by the account, and it needs a proof by the new key in the same transaction. `approveHash` records a hash that `isValidSignature` then accepts. `signer()` returns the verifier and key hash. The address is CREATE2 through the Arachnid deployer with salt 0 over the initial signer, so it survives rotation. The reference client accepts all [19 offline cases](../../spikes/hegota-client/evidence/account-v2-report.json), including the negative controls for a stranger, an old key, a missing new-key proof, replay and the wrong chain.

### Sponsorship and onboarding

A sponsor EOA co-signs the signing hash with secp256k1, checked by the protocol verifier `0x…81a1`. Its own VERIFY frame approves payment. The account's first SENDER frame repays the whole maximum fee in test USDC at a fixed 3,000 USDC per ETH. That frame sits outside any atomic batch. [`sponsor.ts`](../../packages/protocol/src/hegota-account/sponsor.ts) holds the shared policy, and [`app/api/sponsor.ts`](../../app/api/sponsor.ts) adds the chain checks. The policy refuses any DEFAULT frame other than the account's own deploy. [`app/api/onboard.ts`](../../app/api/onboard.ts) deploys the v2 account from an onboarding EOA and mints 100 test USDC. It sends no ETH.

Recovery and push requests are signed by the account's key over an EIP-191 message. The server checks the key against `signer()`, or against the counterfactual address before deployment, and verifies the leanSPHINCS signature in Node. No transaction is needed. The relay caps `eth_getLogs` at 1,000 blocks and parses and caps raw transactions at 32 kB.

### Live results

[`p6-v2-shapes.json`](../../spikes/hegota-live/p6-v2-shapes.json) records every shape from one fresh account that held only test USDC.

| Block | Shape | Gas used | Notes |
| ---: | --- | ---: | --- |
| 3339 | Sponsored first spend | 1,440,384 | Deploys the account and pays. Repay 0.216 test USDC. |
| 3341 | `approveHash` | 502,816 | `isValidSignature` then returns the ERC-1271 magic value |
| 3342 | Atomic swap | 687,456 | 5 USDC for 4.63 tEUR |
| 3343 | Atomic swap with an impossible minimum | 491,616 | The swap frame failed and the approvals rolled back. The repay still landed. |
| 3345 | Rotation | 776,864 | Validation prefix 56,700 gas |
| 3346 | Payment with the new key | 408,352 | |
| 3347 | ETH in from a type-2 transaction | 21,040 | |
| 3348 | Self-paid ETH payment | 568,912 | |

### Limits found on the live mempool

The mempool caps the PROOF and VERIFY execution budgets at 100,000 gas. A prefix of 99,300 was admitted in block 3215 and 101,300 was refused ([`p5-prefix-cap.ts`](https://github.com/Qrypt-Foundation/Qrypt/blob/28c689a93ff2d602e0d2e16fe11f279a710749d3/spikes/hegota-live/p5-prefix-cap.ts)). A Falcon-512 proof checked by a contract verifier costs about 295,000 gas, so it cannot fit. The mempool refused it ([`p4-falcon-proof.ts`](https://github.com/Qrypt-Foundation/Qrypt/blob/28c689a93ff2d602e0d2e16fe11f279a710749d3/spikes/hegota-live/p4-falcon-proof.ts)). The Falcon profile therefore stays a Daisugi archive. Hegotá does emit EIP-7708 logs for ETH transfers, from `0xff…fe`, so activity and push notifications cover ETH too.

### Open risks

- Minting is open and onboarding is free, so sponsored gas costs an attacker nothing. The only limit is a cap of 0.01 test ETH per transaction.
- An approval from `approveHash` is permanent. There is no revoke, and it survives a key rotation.
- Devnet-1 and the larger leanSPHINCS parameters discussed in ACDT 107, around 160 bits with signatures near 6.7 KB, may change the signature format. That would need a new profile and new accounts.
- All of this is test ETH and test tokens on a devnet. The signer, the accounts and the sponsor are unaudited.

## Daisugi accounts

Use [Daisugi backups](https://www.qrypt.money/app?profile=daisugi) or [Falcon archive](https://www.qrypt.money/app?profile=falcon) on the original device and origin. Retain encrypted files separately from their passwords. Addresses, balances, transaction signatures and key permissions do not move across genesis blocks. An archived local key may have been rotated. Local verification cannot establish its current authority.
