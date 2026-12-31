# Architecture

**31 December 2026.** Qrypt runs on one Hegotá devnet at a time. This source is for devnet-1: account v3 needs its rules, and a production build for any other network is refused. Which network is active, with its chain ID and genesis, is in [`networks.json`](../packages/protocol/src/networks.json). Everything after [Daisugi Falcon archive](#daisugi-falcon-archive) describes the retired Daisugi build.

Everything here uses test ETH and test tokens on a devnet. Nothing is audited.

## Wallet presentation

[WalletPage](../app/src/routes/wallet.tsx) owns the unlocked session, transaction reviews and navigation. [DriverDashboard](../app/src/components/dashboard/driver-dashboard.tsx) and [DriverMobile](../app/src/components/mobile/driver-mobile.tsx) render the same [sections](../app/src/lib/wallet/shell.ts) and use the original balance, assets and receive components. Screens below 768 px use bottom tabs. The inspector can stay pinned from 1280 px. Changing sections clears unfinished reviews. The [Hegotá driver](../app/src/lib/hegota/driver.ts) supplies the signing operations and network metadata. The [registry](../app/src/lib/wallet/registry.ts) opens the Hegotá driver by default and the Daisugi archive for `?profile=daisugi`. The archive can restore and back up a key, but it cannot sign.

The extension toolbar and wallet tab use the extension origin's leanSPHINCS vault. Each has its own unlock session. The separate Falcon implementation in the archive still uses Chrome storage and its own dashboard. A profile switch never moves keys or funds.

## What happens when you press Send

```
browser (app/)                          Qrypt API (Vercel)                        Hegotá devnet-1
──────────────                          ──────────────────                        ───────────────
GET /api/sponsor: mode, prices, cap
buildV3: frames + USDC repay
sign the signing hash with leanSPHINCS
  only if the account is short of ETH:
  ── POST /api/station { tx } ────────▶ station layout, caps, repay, v3 code,
                                        current key, proofs, nonce, USDC
                                        ── sends exactly the shortfall ─────────▶ EIP-1559 transfer
  ◀── { hash, topUp } ─────────────────
                                        ── the same bytes, once the ETH landed ─▶ public mempool
wait until the balance covers the fee
  ── eth_sendRawTransaction ──────────▶ /api/hegota relay ─────────────────────▶ public mempool: the sender
     (the same bytes)                                                             approves its own payment,
                                                                                  then included
```

The user signs once. Posting to the station is submitting: once the top-up lands, the station sends the signed transaction too, as well as it can, so closing the tab does not stop the payment. The wallet sends the same bytes itself, and whichever comes second is already known. An account that can cover its own fee and the ETH it sends skips the station, repays nothing and needs no Qrypt service except the relay. [ADR 0005](adr/0005-the-gas-station-takes-a-signed-transaction.md) explains why the station sees the signed transaction.

## The frames

A transaction from account v3 has these frames, in order. [`buildV3`](../packages/protocol/src/hegota-account/tx-v3.ts) builds them in the only shape the public mempool carries: proofs, then one VERIFY frame in which the sender approves execution and payment. There is no deploy frame. Onboarding deploys every account first.

| Mode | Target | Execution budget | What it does |
| --- | --- | ---: | --- |
| PROOF | `0x…81a3` | 23,600 | The account key's leanSPHINCS signature of the 40-byte signing hash. A rotation adds a second one for the new key. |
| VERIFY | account | 10,000 | HASCLAIM for the stored key, then APPROVE execution and payment (flags 3) |
| SENDER | test USDC | 60,000 | `transfer(sponsor, repay)`. Only when the station topped the account up. Outside any atomic batch. |
| SENDER | anything | per call | One frame per call. An atomic batch marks every call but the last. |

In `SPONSOR_MODE=pay` the prefix is different: a second PROOF frame (`0x…81a1`, 3,100) holds the sponsor's secp256k1 signature, the account's VERIFY approves execution only (flags 2), and a VERIFY frame on the sponsor (flags 1) approves payment. That shape is valid in a block, but the public mempool refuses it.

The signing hash commits to each proof's claim and length, not to its bytes, and its first 32 bytes are the transaction's hash. The mempool caps the prefix's execution budgets at 100,000 gas (`MAX_VERIFY_GAS`; data costs do not count). A payment declares 33,600 and a rotation 57,200. `buildV3` refuses anything over the cap. Gas for every shape is in the [account README](../packages/protocol/src/hegota-account/README.md#gas-per-shape).

## Account v3

Each user's account is a 332-byte, hand-assembled runtime. It has no factory and no Solidity. Slots 0 and 1 hold the verifier and the raw 40-byte key, packed so VERIFY can write the claim `0x2828 ‖ key ‖ zero40` to memory without shuffling. A mapping at slot 2 holds approved hashes.

- VERIFY calls `HASCLAIM(verifier, 20, 82)` for the stored key over the 40-byte signing hash, then APPROVEs the scope the frame allows.
- `rotate(verifier, key)` can only be called by the account, through its own SENDER frame. The same transaction must carry a proof by the new key.
- `approveHash(hash)` can only be called by the account. `isValidSignature(hash, sig)` then returns the ERC-1271 magic value for that hash and ignores `sig`.
- `signer()` returns `(verifier, key)`.
- Empty calldata accepts ETH from anyone.

The address is CREATE2 through the Arachnid deployer `0x4e59…956c`, salt 0, over the first key. The browser knows the address before the account exists, and a rotation keeps it. The [account README](../packages/protocol/src/hegota-account/README.md#account-v3) has the bytecode, the API and the gas.

## Gas sponsorship

[`app/api/sponsor.ts`](../app/api/sponsor.ts) and [`app/api/station.ts`](../app/api/station.ts) share one policy, in [`hegota-account/sponsor.ts`](../packages/protocol/src/hegota-account/sponsor.ts), and one set of limits. The server chooses the mode with `SPONSOR_MODE`:

| Mode | What happens |
| --- | --- |
| `station` (default) | `/api/station` tops up accounts that are short. `/api/sponsor` signs nothing. |
| `pay` | `/api/sponsor` co-signs the `pay` frame. For a network whose mempool admits it. |
| `off` | Neither. Accounts with test ETH still pay for themselves. |

`GET /api/sponsor` returns `{ mode, sponsor, usdc, usdcPerEth, maxFeeWei, topUpFeeWei }`, with amounts as decimal strings.

**What a payment costs the user.** The account needs its maximum fee plus the ETH it sends. The station sends only what is missing, and never more than the maximum fee. The repay is that top-up plus `topUpFeeWei`, the flat cost of the station's own transfer, at 3,000 USDC per ETH, rounded up. Unused fee is not refunded in USDC, but it stays in the account as test ETH and makes the next top-up smaller. At the wallet's price a payment from an account with no ETH repays about 0.09 test USDC, and the next ones less, because they use what was left.

**What the station checks.** `POST /api/station { tx, held }` takes the raw signed transaction and the test ETH the account held when the wallet priced it. It must have exactly the station layout, every proof must verify, the account must run v3 with the first proof by its current key, the nonce must be current, the maximum fee must be within the cap, the repay must cover the shortfall that the server computes from the account's balance, and the account must hold that USDC. The station then sends the shortfall and answers `{ account, hash, topUp }`. `sent: true` means that a node took the transfer, not that it landed. Then the station looks after the transfer and submits the payment itself, for as long as the function may run (about 50 seconds).

**What one account can get.** Within one function instance, the transfers to one account at one nonce add up to at most one maximum fee, the highest it asked with. Asking again broadcasts the same signed transfer, a higher fee gets the difference, and ETH that came from the station cannot be sent on to earn another top-up. A transfer counts as lost only when its nonce is used and no receipt has shown for half a minute. This is not guaranteed across instances: two that serve the same account at the same moment can each send one maximum fee, on a node that does not show the other's transfer as pending. The extra stays in the account, makes its next top-ups smaller and counts against every limit.

**Limits.** One transaction's maximum fee is at most 0.0002 test ETH, at most one and a half times its gas at the current price, and for at most 2,500,000 gas. The wallet's largest shape, a swap over two pools, declares 2,348,666. The sponsor commits at most 0.05 test ETH per UTC day, one account at most a tenth of that, and one network (an IPv4 address or an IPv6 /64) at most a tenth, about 160 payments from accounts without ETH. Every limit is checked before a request joins the sponsor's queue and again inside it, and a refused request that is sent again is answered from memory.

- **The daily cap** comes from the sponsor's own balance and nonce, against a record in the Blob store of where the day began. A refill does not raise it for the instances that were running. While the store does not answer, each instance counts its own cap and asks again every 15 seconds.
- **The two shares** are counted in each instance's memory, so another instance counts them for itself.
- **What always holds** is the sponsor's balance. The [runbook](runbook.md#fund-the-sponsor) says how much to keep on it.

A free sponsor can be used up. Wallets and test USDC cost nothing, so someone with ten network addresses can take the whole day's cap. The loss is one day of sponsorship and its test ETH. The [runbook](runbook.md#environment-variables) lists the variables that change the limits. Payments do not depend on the Vercel Blob store. Onboarding, passkey recovery and notifications do.

| Refusal | Status | Meaning |
| --- | ---: | --- |
| `sponsor-cap` | 503 | The day's total is used up |
| `sponsor-account-limit` | 429 | This account has used its share of the day, or the station already covered another transaction of it that has not landed |
| `station-ip-limit` | 429 | This network has used its share of the day, or sends too many requests |
| `sponsor-off` | 503 | The mode does not offer this, or the sponsor is out of test ETH |
| `stale` | 409 | The nonce or the balance moved. The wallet rebuilds. |
| `richer` | 409 | Test ETH arrived after the wallet priced the transaction. The wallet prices it again, so that ETH never pays a fee that is also repaid in test USDC. |

The sponsor cannot move a user's funds. Only the account's key approves anything. If the sponsor is down, an account that holds test ETH can still pay for itself. What the sponsor risks is a top-up that is not repaid, because the account spends the nonce on another transaction first. The limits above bound it.

## Onboarding

`POST /api/onboard { pk, deploy? }` takes a 40-byte leanSPHINCS public key and returns `{ account, created }`. [`app/api/onboard.ts`](../app/api/onboard.ts) computes the v3 address, returns `created: false` if the account has code and at least 1 test USDC, and otherwise sends what is missing, up to two EIP-1559 transactions from `ONBOARD_KEY`. One deploys the account through the CREATE2 deployer with `deployCalldataV3(pk)`. The other mints 100 test USDC to it. It sends no ETH. An account that ran out of test USDC gets the 100 again. Grants take turns in an instance with each other and with the test ETH of [`app/api/faucet.ts`](../app/api/faucet.ts), because they share the EOA's nonce. Whoever's turn it is takes up to 20 waiting requests along, sign-ups and first payments alike: their accounts are read at once, the grants are counted with one store write, and the transactions go out one after another, each once the node took the one before it. One that the node refuses leaves no gap, and the rest are signed again without it. One whose request has waited 45 seconds is neither sent nor counted. A network address may take 5 of these grants a day; the next gets HTTP 429 `{ error, code: "onboard-limit" }`.

**An account begins with its first payment.** At sign-up the wallet sends `deploy: false` and gets only the test USDC. The address has no code yet, so the public faucet still takes it. Right before the first transaction of any kind the wallet asks again with `deploy: true`, waits until the account exists, and then signs. The transaction is reviewed before that, with nonce 1, which is what deployment leaves. A restore finds accounts by their code or by what they hold. One restored before its first payment cannot pay until the user finishes the restore, which names its fee, creates the account and moves it to a fresh key. A fee reviewed in test USDC is never taken in test ETH that came in meanwhile: the user reviews it again. Recovery, notifications and test ETH accept an account that holds test USDC and has no code. A first payment counts against a limit of its own, three times that of new wallets. Devnet-1's public mempool takes no deploy frame, so the account cannot create itself in its first transaction ([ADR 0006](adr/0006-an-account-begins-with-its-first-payment.md)).

## Recovery and push authorization

Recovery and push requests carry `{ pk, signature }`. The signature is the account's current key's leanSPHINCS signature of `authMessage40(message)`: SHAKE256 with a 40-byte output over the EIP-191 preimage of the request's message. [`app/api/_account-auth.ts`](../app/api/_account-auth.ts) reads the account's code and, for v3, `signer()`. [`authorizeAccount`](../packages/protocol/src/hegota-account/server.ts) then checks that the key is the account's current key, or that an undeployed account sits at the key's counterfactual address. It verifies the signature in Node. No transaction is sent. A failed chain read returns HTTP 502.

Passkey recovery stores the recovery phrase's 32 bytes of entropy, encrypted under the passkey, in a private Vercel Blob store. One passkey keeps one record per account, and each record is written only with its own account's key. A new account joins a passkey that already holds records only with a signature from one of those accounts as well. Push stores the browser's Web Push subscription there. Lookups need no key, so each instance keeps answers for half a minute and reads the store for at most 60 a day. 30 of them are only for ids in `recovery/index.json`, the list of ids that have a record, and 10 only for accounts still being set up. Past that a lookup gets HTTP 429, and saves go on. Timestamps must be within 5 minutes.

## Recovery phrase and accounts

Every key comes from a 24-word BIP-39 phrase, by [lean-sphincs wallet/key-derivation.md](https://github.com/ethereum/lean-sphincs/blob/6d62508f2/wallet/key-derivation.md): PBKDF2-HMAC-SHA512 to B, HMAC-SHA512 under `leanSPHINCS seed` to the master node, then hardened SLIP-0010 steps along `m/44'/1272979177'/account'/0'/index'`. The 32-byte key at the last level is the signer's seed. [`phrase.ts`](../app/src/lib/hegota/phrase.ts) does this and `pnpm test:phrase` checks it against the standard's vectors. Only 24-word phrases are accepted.

- **Account N** is `account' = N - 1`. Its address comes from its index 0 key, and a rotation never changes it.
- **Rotate key** moves the account to the next index. No new backup is needed, because the phrase already contains it.
- **Create** shows the words and asks for three of them before the wallet opens. **Add account** opens the next `account'` of the same phrase in a new slot with the same password or passkey. Only the account being opened is unlocked, and **Lock** ends the session of every account in every tab.
- **Restore** (phrase or passkey) derives each account's index 0 key to get its address, reads the account's current signer, looks through its first 256 keys for the one that matches, and sends a rotation to the next index before payments. The vault marks the account as securing until that rotation lands. If another device then restores the account, this one says that it moved and offers to take it back, which rotates again.
- **Replace recovery phrase** stores a new phrase as another account, then moves test ETH, test USDC and tEUR to it in one atomic transaction. Other tokens stay behind and are listed. The old account still opens from the old phrase.
- The local signature counter is per key and reads its limit from the signer's profile. The last signatures are kept for a rotation, so a key at its limit can still hand over.

The vault keeps the phrase's entropy, `account'`, the key index, a securing flag and the address. The encrypted backup file is gone. Vaults from before recovery phrases hold a random seed and are not opened by this build. Every vault belongs to one chain ID and genesis, so a relaunched network opens as a new wallet and leaves the earlier data in place.

## RPC relay

The public RPC sends no CORS headers, so the website reaches it through [`/api/hegota`](../app/api/hegota.ts). The relay holds no key and has one fixed upstream. The wallet sends the reads it makes at the same time as one request of up to 20 calls, because Vercel counts requests. A transaction goes alone. The relay forwards only allowlisted methods, checks every parameter's shape, caps `eth_getLogs` at 1,000 blocks, and forwards `eth_sendRawTransaction` only for a type-6 transaction on this chain of at most 32 kB. The extension calls the upstream directly with host permission.

## Swaps

[`scripts/deploy-hegota.ts`](../scripts/deploy-hegota.ts) deployed test USDC, tEUR, canonical Permit2 and the Uniswap v4 stack on Hegotá. It seeded a USDC/tEUR pool at 0.05% and an ETH/USDC pool at 0.30%. The wallet builds the approve, Permit2 and Universal Router calls with `lib/swap.ts`, as on Daisugi, and sends them as one atomic batch after the USDC repay. If the price moves past the minimum, the batch rolls back and only the repay lands. [Block 8272](https://www.qrypt.money/inspect?tx=0xa6a9733dac77c1bdf89dbeb36759ed19e0382383a1701d03b715b871668bf178) of devnet-1 shows that case live.

## Dapp connection and message signing

The extension suite (`scripts/e2e-extension.ts`) and the popup dapp suite (`scripts/e2e-dapp.ts`) connect, sign and pay against a live network, and check that `personal_sign` and `eth_signTypedData_v4` signatures return the ERC-1271 magic value.

- Dapps reach Qrypt through the extension (EIP-6963) or through the web wallet's `/connect` popup. Both share one review screen.
- `eth_sendTransaction` becomes a SENDER call. When the account lacks ETH for the fee, the gas station tops it up, and the review shows the exact test USDC repay.
- `personal_sign` and `eth_signTypedData_v4` become an `approveHash` transaction for the EIP-191 or EIP-712 digest. After it lands, the dapp checks the account's `isValidSignature`. The protocol's leanSPHINCS verifier answers only HASCLAIM inside a frame transaction, so a contract cannot check the signature during a dapp's `eth_call`. The approval has to live onchain.

## Payment notifications

[`scripts/push-watcher.ts`](../scripts/push-watcher.ts) runs on a machine we operate. It reloads subscriptions from Blob every ten minutes, through the cache. Every few seconds it reads new `Transfer` logs to subscribed accounts, for test USDC, tEUR and ETH, and sends Web Push. ETH transfers come from EIP-7708 logs at `0xff…fe`. After downtime it catches up at most 1,000 blocks.

## Contracts

Addresses are in [`deployments/current.json`](../deployments/current.json), a copy of the active network's deployment file that the app and the API bundle. The network itself (chain ID, genesis, RPC, explorer, faucet) is one record in [`packages/protocol/src/networks.json`](../packages/protocol/src/networks.json).

| Contract | Address, or its field in the deployment file | Notes |
| --- | --- | --- |
| Account v3 | per user | CREATE2 over the first key. No factory. |
| leanSPHINCS verifier | `0x…81a3` | Native to the protocol. No code. |
| secp256k1 verifier | `0x…81a1` | Native to the protocol. Checks the sponsor's proof in `pay` mode. |
| `MockUSDC` | `usdc` | Test USDC, 6 decimals, open `mint` |
| `MockToken` (tEUR) | under `tokens` | Test euro, open `mint` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | Canonical address |
| Uniswap v4 | under `uniswap` | PoolManager, PositionManager, Universal Router, V4Quoter, StateView |
| Sponsor | `sponsor` | EOA. Tops accounts up in test ETH, repaid in test USDC. |
| Onboarding | `onboard` | EOA. Deploys accounts and mints their test USDC. |

## Why the Falcon profile stays on Daisugi

A Falcon-512 proof checked by a contract verifier costs about 295,000 gas. That is nearly three times the 100,000 cap, and the live mempool refused it ([probe](https://github.com/Qrypt-Foundation/Qrypt/blob/28c689a93ff2d602e0d2e16fe11f279a710749d3/spikes/hegota-live/p4-falcon-proof.ts)). Hegotá has no native Falcon verifier. The Falcon profile is therefore a Daisugi archive.

## Trust and limits

- The signer, the account runtime and the sponsor are experimental and unaudited.
- Minting is open and onboarding is free, so an attacker pays nothing for a sponsored transaction. What bounds the sponsor is its [limits](#gas-sponsorship), and using them up closes the station for everyone until midnight UTC.
- An `approveHash` approval is permanent. There is no revoke, and it survives a key rotation.
- The repay covers the maximum fee. The unused part stays in the account as test ETH, not USDC.
- The Uniswap pools are test liquidity we seeded. Their prices are what we set.
- Recovery and notifications use our private Blob store. Notifications also need the push watcher running.
- A later devnet may change the signature or the transaction format, which would need new accounts.

## Daisugi Falcon archive

Everything below describes the retired Daisugi build and its Falcon profile.

### Falcon demo architecture

Qrypt runs on Daisugi, a public EIP-8141 devnet on Nethermind (chain id 701563864). Addresses are in `deployments/701563864.json`, which the app and the API both bundle.

### What happens when you press Send

```
browser (app/)                         Qrypt API (Vercel)                     Daisugi (Nethermind)
──────────────                         ──────────────────                     ────────────────────
build frame tx
sign sighash with Falcon-512
  ── POST /api/sponsor { tx } ───────▶ decode, checkSponsorable:
                                       frame shapes, repay >= quote,
                                       sender code hash, USDC balance
  ◀── { signature, fee } ──────────── secp256k1 co-signature (index 1)
add signature 1
  ── eth_sendRawTransaction ─────────────────────────────────────────────▶ public mempool: run both VERIFY
     (https://daisugi.fyi/rpc)                                              frames, 500k VERIFY budget → admit
                                                                            included in a block
```

The wallet submits the transaction itself. The sponsor only returns a signature.

### Wire format

Daisugi runs Nethermind at `af50ed1917`. Its frame transaction is:

```
0x06 || rlp([chainId, nonceKeys, nonce, sender, frames, signatures, [maxFee, maxPriorityFeePerGas], blobHashes])
frame     = [mode, flags, target, [execution, state], value, data]
signature = [scheme, signer, msg, signature]
```

- `nonceKeys` must be present. The empty list selects the sender's account nonce (EIP-8250). Leaving it out is refused as "legacy nonce is not allowed".
- `maxFee` is the total wei the payer can be charged, not a per-gas price. `withMaxFee` sets it to (sum of frame limits + an upper bound on intrinsic gas) times `maxFeePerGas`.
- Modes are DEFAULT 0, VERIFY 1, SENDER 2. Flags carry the approval scope a VERIFY frame may grant (PAYMENT 0x1, EXECUTION 0x2, both 0x3) and ATOMIC_BATCH 0x4.
- Signature schemes are ARBITRARY 0, SECP256K1 1, P256 2. A `null` target or signer means the sender.
- State gas reads 0 on Daisugi. Storage writes and code deposit (200 gas per byte) are paid from execution gas, so every frame's state limit is 0.

The encoder and decoder are `packages/frametx/src/tx.ts`. `decodeTx` is the exact inverse of `encodeTx`, which is what lets the sponsor take the raw transaction.

#### Signature hash elision

The signature hash is keccak256 of the encoded transaction, except that every signature entry with an empty `msg` has its bytes replaced by their length. So the hash commits to how long each signature is, but not to its bytes.

A wallet transaction has two such entries: the Falcon signature at index 0 and the sponsor's secp256k1 signature at index 1. Both sign the same digest. The account signs first, the sponsor signs after, and neither signature changes what the other signed. The placeholders the builder puts in are zero bytes of the right length (1,064 and 65).

### The frames

| # | Mode, flags | Target | Execution limit | What it does |
|---|---|---|---|---|
| 0 | VERIFY, EXECUTION | account (null) | 420k | `QryptAccount` checks the Falcon signature and approves execution |
| 1 | VERIFY, PAYMENT | sponsor EOA | 10k | No calldata. The EOA's default code checks the secp256k1 signature at index 1 and approves payment |
| 2 | SENDER | MockUSDC | 80k | `transfer(sponsor, fee)` |
| 3… | SENDER | anything | 300k by default, 80k for a transfer | One frame per call |

The builder is `buildWalletTx` in `packages/frametx/src/wallet.ts`. `buildQPayTx` is the single-payment case.

The fee is `ceil(maxFee * usdcPerEth / 1e18)` USDC base units, with `usdcPerEth` = 3,000 USDC. It is charged on the maximum, so unused gas isn't refunded.

With `atomic: true`, every call frame but the last gets ATOMIC_BATCH, so a revert in any call undoes all of them. The repayment frame stays outside the batch, so the sponsor is repaid either way. `pnpm check:atomic` proves the flag works on Daisugi.

#### The mempool budget

Daisugi nodes run `--TxPool.FrameTxMaxVerifyGas=500000`. The cap counts the declared VERIFY execution limits plus each signature's verification cost (100 for ARBITRARY, 2,800 for secp256k1). A wallet transaction declares 420,000 + 10,000 + 100 + 2,800 = 432,900.

Nethermind's validation tracer also limits what VERIFY frames can touch. The account's VERIFY reads only its own storage and staticcalls a verifier that reads no storage. The sponsor's VERIFY is an EOA running default code. The recognized prefix is `[only_verify account, pay sponsor]`.

There is no alt mempool and no sidecar. The transaction goes to Daisugi's own public mempool.

### Contracts

| Contract | Path | Address | Notes |
|---|---|---|---|
| `QryptAccount` | `contracts/src/QryptAccount.yul` | per user | Raw Yul. See below |
| `QryptFalconVerifier` | `contracts/falcon/src/QryptFalconVerifier.sol` | `0x1a6b5134731c8412c47Ac88EFf29a9937A9C269A` | `verify(pubkey, digest, sig)` returns `0x024ad318` or `0xffffffff` |
| `FalconKeyConverter` | `contracts/falcon/src/FalconKeyConverter.sol` | `0xb27F5c52C50AEBf54421db8AeDfdE0f31b2411c3` | Coefficient-domain key to NTT-domain key, read once with `eth_call` |
| `MockUSDC` | `contracts/src/MockUSDC.sol` | `0x82021fE8E48cBF9c7827f8CdDadA6B464F0D5152` | Test USDC, 6 decimals, open `mint` |
| `MockToken` (tEUR) | `contracts/src/MockToken.sol` | `0x2a5a75edef1A8530d41DD0aA28308955ADf4dB5B` | Test euro, open `mint`, used by the demo dapp's faucet |
| Sponsor | EOA | `0xAfa7d62B36848068eF70fc115a1a113f08dB7d3f` | Not a contract. Pays gas in ETH, repaid in USDC |

Every contract is CREATE2-deployed through `0x4e59b44847b379578588920cA78FbF26c0B4956C` with the salt `keccak256("qrypt/daisugi/v1")`, so `pnpm setup` is idempotent.

#### The account

`QryptAccount.yul` is raw Yul. Solidity can't emit the frame opcodes, so they go through `verbatim`.

Storage: slot 0 holds the verifier address, slots 1 to 32 hold the 1,024-byte NTT-domain Falcon public key. The initcode is the Yul object followed by 32 bytes of verifier address and the 1,024-byte key. The constructor writes them to storage.

When the caller is the entry point (a VERIFY frame), the account:

1. checks that signature 0 is 1,064 bytes long,
2. reads the signature hash with TXPARAM 0x08,
3. copies the signature with SIGDATACOPY,
4. staticcalls the verifier with `verify(pubkey, digest, sig)` and requires the magic value,
5. reads the current frame's allowed scope with FRAMEPARAM ALLOWED_SCOPE and APPROVEs exactly that scope.

Reading the scope from the frame means the same code works as `only_verify` (scope EXECUTION, a sponsor pays) or as a self-paying VERIFY.

Otherwise it serves calls:

| Function | Notes |
|---|---|
| `isValidSignature(bytes32, bytes)` | ERC-1271. Runs the same verifier call on the given hash |
| `rotateKey(bytes)` | Self only. Replaces the 1,024-byte key, emits `KeyRotated(oldKeyHash, newKeyHash)` |
| `setVerifier(address)` | Self only |
| `falconPubkey()`, `verifier()` | Views |
| empty calldata | Accepts ETH |

Anything else reverts. There is no `execute`: a SENDER frame already calls its target as the account. "Self only" means a SENDER frame from the account, which needs a valid Falcon VERIFY first.

The Falcon VERIFY frame used 367,038 gas in the proof transaction: about 295k for the verifier and about 67k to read the key from storage.

#### CREATE2 accounts, no factory

An account's address is the CREATE2 address of its initcode through `0x4e59…956C`, with salt `keccak256(nttKey)` (`packages/frametx/src/account.ts`). The browser computes the address before the account exists, and onboarding checks the server deployed exactly that address.

The address depends on the account code, the verifier and the key the account was created with. Rotating the key keeps the address. A new account code or a new verifier means new addresses for new accounts.

#### The verifier

`QryptFalconVerifier` is Falcon-512 verification on ZKNOX's eight-lane `falcon_core8` NTT (ETHFALCON `012e080`, experimental, unaudited). The difference from NIST Falcon is hash-to-point:

- seed = keccak256(salt(40) || digest),
- the stream is keccak256(seed || uint64 counter), read as 16-bit big-endian draws, keeping draws below 5q (61,445),
- each kept draw is reduced mod q and folded straight into the s1 norm.

This is the same counter-mode stream as ZKNOX `hashToPointEVM`. It is not NIST FN-DSA. Signatures from a standard Falcon library won't verify.

The signer is `@noble/post-quantum` 0.7.1 with its `HashToPoint` replaced by the same keccak stream (`patches/@noble__post-quantum@0.7.1.patch`, applied by `pnpm install`).

Why: the NIST verifier costs 590k to 640k gas, and SHAKE256 hash-to-point plus the s1 norm alone was 478k. That doesn't fit a 500k VERIFY budget. With keccak, a verify costs 297,220 gas in `forge test` (`test_verifyGasFitsDaisugiCap`).

The forge suite (`contracts/falcon/test/QryptFalcon.t.sol`, 6 tests) checks wallet signatures verify, tampering is rejected, the gas bound, the account's storage and ERC-1271, that `rotateKey` and `setVerifier` are self only, and that the account accepts ETH.

### The sponsor

`app/api/sponsor.ts` takes `POST { tx: 0x06… }`, decodes the raw transaction, and runs `checkSponsorable` from `packages/frametx/src/sponsor.ts`. It co-signs only if:

- the chain id matches,
- frame 0 is a VERIFY on the sender with flags EXECUTION,
- frame 1 is a VERIFY on the sponsor with flags PAYMENT, no data and no value,
- frame 2 is a SENDER `usdc.transfer(sponsor, fee)` with no value,
- there is at least one call after it, and no VERIFY frame among the calls,
- signature 0 is a 1,064-byte ARBITRARY entry and signature 1 is the sponsor's 65-byte secp256k1 slot, and there are no others,
- `maxFee` is under the sponsor's cap (2 x total frame gas x 10 gwei),
- `fee` is at least the quote for `maxFee`,
- keccak256 of the sender's code equals `accountCodeHash` from the deployment,
- the sender holds at least `fee` USDC now.

Then it returns `{ signature, fee }` (`yParity || r || s`). A refusal is HTTP 422 with the reason, for example "fee … is below the quote …".

The repayment runs after payment is approved, so this off-chain check is what protects the sponsor. If the repayment still fails (the account spent its USDC between the check and inclusion), the sponsor loses one transaction's gas.

What the sponsor can and can't do:

- It can't move a user's funds. Its signature only satisfies the PAYMENT VERIFY frame. Execution is approved only by the account's Falcon check, and the signature hash commits to every frame.
- It can refuse to sign. If it's down, the app can't send.
- It holds an ETH float, which `pnpm setup` tops up.

Nethermind caps every code paymaster at one pending transaction and bans SLOAD outside `tx.sender` during validation. An EOA payer uses default code and has neither limit, which is why the sponsor is an EOA and not a contract.

### Onboarding

`app/api/onboard.ts` takes `POST { pubkey: 0x<1024-byte NTT key> }`:

1. computes the CREATE2 address from the deployment's account code, the verifier and the key,
2. returns `{ account, created: false }` if that address already has code,
3. otherwise sends one frame transaction from `ONBOARD_KEY`: a CREATE2 deploy of the account (2M execution gas) and `usdc.mint(account, 100 USDC)`,
4. returns `{ account, created: true }`.

The browser converts its coefficient-domain key to NTT form with a free `eth_call` to `FalconKeyConverter`, computes the expected address, calls onboard, and refuses an answer that doesn't match.

EOA transactions (onboarding, deploy scripts) use `sendEoaTx` in `packages/frametx/src/eoa.ts`: one VERIFY frame on the EOA with scope EXECUTION_AND_PAYMENT, checked by default code against a secp256k1 signature at index 0, then the calls as SENDER frames.

### RPCs

| Who | RPC | Why |
|---|---|---|
| Browser | `https://daisugi.fyi/rpc` (`VITE_NODE_RPC`) | Allows any origin, and admits frame transactions |
| API and scripts | `https://rpc.daisugi-devnet-0.ethpandaops.io` (`QPAY_NODE_RPC`) | Returns the node's own rejection reasons, but sends no CORS headers |

Explorer: `https://explorer.daisugi.fyi`.

The node serves at most 10,000 blocks per `eth_getLogs`. Activity scans from the deployment's `startBlock` in 9,999-block windows and caches what it has read in `localStorage`, so later loads only scan new blocks. ETH activity comes from EIP-7708 transfer logs.

### Swaps (Uniswap v4)

Daisugi had no DEX and no Permit2, so `scripts/deploy-uniswap.ts` deploys them from the deployer's own frame transactions:

- **Permit2** at its canonical address `0x000000000022D473030F116dDEE9F6B43aC78BA3`, by replaying its mainnet CREATE2 input (`salt || initcode` through the same `0x4e59` deployer, `scripts/lib/permit2-mainnet-create2.hex`). The canonical address keeps the app's constants valid.
- **PoolManager, PositionManager, Universal Router 2.1.0, V4Quoter, StateView**, CREATE2-deployed from the official npm artifacts. Addresses are under `uniswap` in the deployment.
- **Pools:** USDC/tEUR at 0.05% (1 tEUR = 1.08 USDC, seeded with 1M tEUR and 1.08M USDC), and ETH/USDC at 0.30% (3,000 USDC per ETH, the sponsor's rate, seeded with 3 ETH). Both are full range.

In the app:

- `lib/uniswap-v4.ts` is pure: pool keys, price math, and router calldata in the Universal Router 2.1.0 struct layouts.
- `lib/swap.ts` routes (direct, or two hops through USDC), quotes with V4Quoter, and measures price impact against StateView. It builds `token.approve(Permit2, amountIn)`, `Permit2.approve(router, amountIn, 0)` (this block only) and `UniversalRouter.execute`. ETH in skips the approvals.
- The swap runs as an atomic batch. If the output is below the minimum, the approvals are undone too, and only the gas fee is paid.
- `useWallet().actions.swap` re-quotes before signing and stops if the market moved past the reviewed minimum.

### Connecting dapps

```
dapp page                 web wallet (no install)                       Qrypt extension
─────────                 ───────────────────────                       ───────────────
EIP-1193 request ──▶ createQryptPopupProvider               inpage.js (EIP-6963 announce) ─▶ content.js ─▶ background.js
                     window.open(/connect)                               chrome.windows.create(approve.html?rid=…)
                            │ postMessage (origin from browser)                  │ chrome.runtime messages (origin from sender tab)
                            ▼                                                    ▼
                     /connect, key in the site's localStorage      approve.html, key in the vault (unlock first if locked)
                            └──────────── same review / execute code (lib/connect/approve.ts) ───────────┘
```

- Reads (`eth_call`, balances, receipts) go straight to the node. Only the approval methods open an approval screen.
- The requesting origin is never taken from the dapp's payload. The popup uses `MessageEvent.origin`. The extension uses the sender tab's URL.
- `eth_sendTransaction` becomes one call in a wallet transaction, goes through the sponsor and the public mempool, and returns the frame transaction hash.
- Signatures are Falcon-512 over the EIP-191 or EIP-712 hash. Dapps check them with the account's ERC-1271 `isValidSignature`.
- The extension's pages (popup, dashboard, onboarding, approve) are built from the same `app/src` by `app/vite.extension.config.ts` into `extension/dist`. They call `/api/onboard` and `/api/sponsor` on `VITE_API_BASE`, which defaults to `https://www.qrypt.money`.

### The vault (extension and web wallet)

`lib/vault/core.ts` is one implementation with two storage backends: `chrome.storage` in the extension, and `localStorage` and `sessionStorage` on the website.

- A random 256-bit data key encrypts the Falcon seed with AES-GCM. The data key is wrapped once per unlock method: by a PBKDF2-SHA-256 key from the password (600k rounds), and optionally by an HKDF key from Touch ID's WebAuthn PRF output.
- Unlocking puts the data key in `chrome.storage.session`: memory only, cleared on browser restart, not readable by content scripts. The background worker clears it after 15 idle minutes. Activity in any extension page keeps it alive.
- Signing reads the seed through the `KeyStore` interface (`lib/keystore.ts`). The website plugs in localStorage, the extension plugs in the vault. Everything above it (`useWallet`, the components) is shared.
- Touch ID and Face ID are offered only when `getClientExtensionResults().prf` comes back enabled. Without PRF there's no secret to wrap the key with.

### Face ID recovery

- Creating with Face ID makes a discoverable passkey for `qrypt.money` with PRF. Its PRF output, through HKDF, gives a key-encryption key.
- The client seals the Falcon seed under that key and `PUT`s `/api/recovery` with `{id: sha256(credentialId), record, ts, signature}`. The signature is the account's current Falcon key over `Qrypt recovery v1 / id / account / sha256(record) / ts`. The server checks it by calling the account's ERC-1271 `isValidSignature`, accepts a timestamp within 5 minutes, and refuses to point an existing id at a different account. Records go to a private Vercel Blob store.
- On a new device, "recover with Face ID" asks for any Qrypt passkey, fetches the record by the credential's hash, decrypts it, and checks onchain that the key still controls the account.
- Rotating the key re-uploads the record, signed by the new key.

### One dashboard, three hosts

`components/dashboard/wallet-dashboard.tsx` is the wallet on wide screens: a sidebar (Portfolio, Send, Activity, Under the hood, Settings) with the open section in the URL hash. The website's `/app?profile=falcon` and the extension's Falcon dashboard both render it on the same `useWallet()`. "Keep open beside wallet" pins the inspector as a right panel on screens 1280 px and wider. Phones get `components/mobile/`. The popup has its own compact layout.

The inspector ("Under the hood") shows the frames with their gas, and the two gates a transaction passes: the sponsor's co-signature, then the public mempool. Its stress tests send a tampered signature (the mempool refuses it) and an underpaid fee (the sponsor refuses it).

### Phone app and push

- `/app` below 768 px renders `components/mobile/`: home, number-pad send, receive (QR of a pay link), scan, activity, settings. Pay links, EIP-681 URIs and plain addresses all parse through `lib/payment-request.ts`.
- `manifest.webmanifest`, the icons and the Apple meta tags make it installable. `public/sw.js` has no fetch handler and no cache, so the code that runs is always the deployed code. It only shows push notifications.
- Turning notifications on subscribes the browser (VAPID) and `POST`s `/api/push` with the subscription, signed by the Falcon key and checked through ERC-1271 like recovery. Only known push-service hosts are accepted.
- `scripts/push-watcher.ts` runs on a machine we operate. It reloads subscriptions from Blob every minute, reads `Transfer` logs to those accounts every few seconds (ERC-20s, and ETH through EIP-7708), and sends Web Push.

### Trust and limits

- The Falcon verifier is experimental, unaudited ZKNOX code, with our keccak hash-to-point. It is not NIST FN-DSA.
- The sponsor is a server we run. It can't move funds, but if it's down the app can't send.
- The sponsor charges on `maxFee`, not on gas used. There is no refund yet.
- Onboarding is open: each new key gets an account and 100 test USDC from the operator float, with no sybil check.
- Each user's Falcon key lives in their browser, encrypted by the vault, and is recoverable from their backup file or, with Face ID, from the ciphertext on our server.
- Recovery and notifications use our private Blob store. Notifications also need the push watcher running.
- The Uniswap pools are test liquidity we seeded. Their prices are what we set.
- The extension needs the hosted site for onboarding and co-signatures.
- Upstream EIP-8141 has moved on to PROOF frames since Daisugi's build, so a later devnet will need another port.
