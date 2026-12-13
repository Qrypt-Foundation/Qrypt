# 17 · A leanSPHINCS wallet in Qrypt

[Research index](README.md) · 13 December 2026 · Experimental web profile · Disposable Daisugi ETH only

The [web wallet](../../app/src/routes/wallet.tsx) now uses the [512-byte custom account](programmable-lean.md). It can pay its own fees, change signing keys and check an app signature. [Earlier public payments](live-payments.md) used other account bytecode. The integrated profile now has [public payments and swaps](phase-2-live.md).

## Try the flow

1. Run `pnpm app` and open [the local lean wallet](http://localhost:5180/app) in a secure browser context with Web Locks and WASM. For a demo without the Qrypt backend, serve the static app build with the usual SPA fallback for `/app`. The wallet still needs the public Daisugi RPC. The [router](../../app/src/routes/app.tsx) opens the default leanSPHINCS account. Use **Add account** for another independently locked account or `/app?profile=falcon` for the sponsored demo. See [the current version policy](ethereum-upgrades.md).
2. Choose a password or supported passkey. Download the encrypted backup, then reopen it to check the key. Keep the password separate. A device passkey alone cannot restore this profile. Use one signing device.
3. Copy the address and use the [public faucet](https://faucet.daisugi-devnet-0.ethpandaops.io/) before activation. Confirm the balance, leave room for the displayed maximum fee and send a small amount to another test address. The first transaction deploys, verifies and pays. Later payments skip deployment. Once code exists, use transfers for top-ups. See the [faucet investigation](faucet.md).
4. Check the explorer link and each frame. A failed transfer can leave an active account and cost fees. If submission is uncertain the wallet keeps the last hash and blocks another send. An indefinitely dropped transaction currently requires manual reconciliation. Inclusion reflects the block seen at receipt time and carries no finality guarantee.
5. To rotate, download and reopen the next key’s backup before approving. Keep both backups until inclusion. Check the address is unchanged and run **Check app signature**. Restore the current file in a fresh browser profile. The old file should fail the onchain key check.

## What changed

- The [transaction builder](../../app/src/lib/lean/account.ts) pins a CREATE2 template and uses the original 32-byte public key to reconstruct the address across rotations. [Network checks](../../app/src/lib/lean/network.ts) verify chain, genesis, head freshness, code, nonce, balance, active key, fee ceiling, payer and frame statuses. They trust the RPC. At block 179254 the [public RPC](https://daisugi.fyi/rpc) returned the expected genesis and both pinned dependency hashes via eth_getBlockByNumber and eth_getCode. No wallet was funded or transaction broadcast during integration.
- The [worker](../../app/src/lib/lean/signer.worker.ts) checks the WASM hash and verifies each 7,740-byte signature with the [TypeScript implementation](../../packages/lean/leansphincs.ts). The [vault and backups](../../app/src/lib/lean/keys.ts) use a separate storage namespace. File encryption uses AES-GCM with profile, chain and genesis as authenticated data and PBKDF2-SHA256 with 600,000 iterations. Rotation stages the key until storage slot zero confirms the change. The wallet verifies possession locally. The [contract](../../spikes/first-payment/custom/LeanAccount.yul) does not enforce that proof.
- A local counter reserves a signature before signing and stops at 2²⁰ per key. The backup captures only a snapshot. Multiple devices, stale files and local storage rollback defeat global accounting. The signer lacks constant-time guarantees. Read the [security review](lean-security.md) and [profile constraints](lean-profiles.md).
- The initial scope was test ETH and a fixed ERC-1271 challenge. [Phase 2](phase-2.md) adds tokens, sponsorship, swaps, Connect, the extension and opt-in recovery. No existing account changes algorithm. The separate migration experiment uses different bytecode and addresses.

## Reproduce and release criteria

Run `pnpm test:lean` with Playwright Chromium installed. The [test](../../scripts/e2e-lean.ts) loads the production bundle in isolated contexts, intercepts requests, decodes and checks real signed frames and simulates RPC state. It covers password unlock, restore before activation, wrong chain, first spend, rotation, app proof, stale backup rejection, restored repeat spend, pending reload and a failed final frame. It does not execute an EVM or test hardware passkeys. See the [Nethermind suite](../../spikes/first-payment/README.md) for contract execution.

Rebuild the account with `node scripts/build-lean-account.mjs` using solc 0.8.30. Follow the [WASM build instructions](../../spikes/first-payment/wasm/README.md), then compare and run the vectors from the repository root.

```sh
cmp spikes/first-payment/wasm/build/leansphincs.wasm app/src/lib/lean/signer.wasm
node --test spikes/first-payment/lean/test/*.test.ts spikes/first-payment/wasm/test/*.test.ts
```

Before promoting this profile, record a fresh public faucet payout, first and repeat receipts, rotation, post-rotation restore and app proof with the operator offline. Exercise interrupted submission and chain reorganization, test passkeys and mobile browsers, and review signer, verifier and account code independently.
