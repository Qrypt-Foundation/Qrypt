# Runbook

**15 December 2026 · [Hegotá devnet-0 transition](research/hegota-transition.md).** The default wallet now targets Hegotá. Daisugi instructions below are historical. Its services have retired.

How to operate Qrypt on Daisugi (chain id 701563864). Live addresses are in `deployments/701563864.json`.

Never print, paste or commit a key. Everything in `.qpay/` is a disposable testnet key and stays out of git.

## Check the chain is alive

```sh
curl -s -X POST -H 'content-type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' https://rpc.daisugi-devnet-0.ethpandaops.io
```

Run it twice a few seconds apart. The block number should go up. The explorer is https://explorer.daisugi.fyi.

To check our contracts are still there, `eth_getCode` on `verifier`, `usdc` and `account` from the deployment JSON should return code, not `0x`.

## Keys

| Key | File | Used by | Needs ETH |
|---|---|---|---|
| Deployer | `.qpay/daisugi-deployer.key`, or `QPAY_DEPLOYER_KEY` | `pnpm setup`, `pnpm deploy:uniswap` | Yes. It pays for deploys, the floats, and the 3 ETH in the ETH/USDC pool |
| Sponsor | `.qpay/daisugi-sponsor.key` | `/api/sponsor` (`SPONSOR_KEY`), CLI scripts | Yes. `pnpm setup` tops it up to 4 ETH when it drops below 2 |
| Onboard | `.qpay/daisugi-onboard.key` | `/api/onboard` (`ONBOARD_KEY`) | Yes. `pnpm setup` tops it up to 1 ETH when it drops below 0.5 |
| Demo account | `.qpay/falcon-seed.hex` | `pnpm send`, `pnpm swap`, `pnpm check:atomic` | No. It's a Falcon account that pays gas in USDC |

Each file is created on first use. `pnpm setup` writes the sponsor's address into the deployment JSON as `sponsor`. The `SPONSOR_KEY` on Vercel must be the same key, or the sponsor signs for an address the transactions don't name and every send fails. The same goes for `ONBOARD_KEY` and the onboard key that `pnpm setup` funded.

## Deploy order

Build first. The scripts read Foundry artifacts from `contracts/out` and `contracts/falcon/out`.

```sh
pnpm install
pnpm build:contracts && (cd contracts/falcon && forge build)
```

1. **Fund the deployer.** Run `pnpm setup` once. It prints the deployer address and balance before it does anything else. Send Daisugi ETH to that address. The deployer needs enough for the sponsor float (4 ETH), the onboard float (1 ETH), the 3 ETH Uniswap seed, and gas. Code deposit is paid as execution gas on Daisugi (200 gas per byte), so deploys use a lot of gas, but the base fee is tiny.
2. **Core contracts.**
   ```sh
   pnpm setup
   ```
   Deploys `QryptFalconVerifier`, `FalconKeyConverter`, `MockUSDC` and tEUR, tops up the sponsor and onboard keys, deploys the demo account with 1,000 test USDC, checks its runtime code matches the artifact, and writes `deployments/701563864.json`.
3. **Uniswap.**
   ```sh
   pnpm deploy:uniswap
   ```
   Replays Permit2 at its canonical address, deploys PoolManager, PositionManager, Universal Router, V4Quoter and StateView, and seeds USDC/tEUR and ETH/USDC. It adds `uniswap` to the deployment JSON.
4. **Smoke test.** See [Checks](#checks).
5. **Ship.** Commit the deployment JSON and redeploy the site. The JSON is bundled into the app and the API.

Both scripts are idempotent. Every contract is CREATE2-deployed through `0x4e59b44847b379578588920cA78FbF26c0B4956C` with a fixed salt, so a rerun skips anything that already has code. `deploy:uniswap` skips a pool that already has liquidity. `pnpm setup` keeps the existing `startBlock` and `uniswap` entries.

## Funding the floats

Rerun `pnpm setup`. It only sends ETH to the sponsor or onboard key when that key is under half its target. Nothing else changes if the contracts exist.

To see the balances without changing anything, call `eth_getBalance` on `sponsor` from the deployment JSON and on the onboard address `pnpm setup` prints.

When the sponsor runs dry, expect the mempool to refuse sends because the payer can't cover the max fee. When the onboard key runs dry, `/api/onboard` returns 502.

## Redeploying a contract

CREATE2 addresses follow from the initcode. Change a contract and rebuild, and `pnpm setup` deploys it at a new address. Unchanged contracts keep theirs.

- **New verifier.** New accounts get new addresses, because the verifier address is part of the account's initcode. Existing accounts keep using the verifier in their slot 0 until they call `setVerifier` themselves.
- **New account code.** `accountCode` and `accountCodeHash` change. The sponsor only co-signs for senders whose code hash matches, so existing accounts stop being sponsored, and every user gets a new address. The app keys its saved account by code hash and verifier, so users go through onboarding again. Their Falcon key is reused.
- **New MockUSDC.** Balances start from zero. Rerun `pnpm deploy:uniswap` too, so new pools are made against the new token.

After any redeploy: commit `deployments/701563864.json`, redeploy the site, and rebuild the extension.

If Daisugi is reset, every contract and balance is gone. Fund the deployer again and run the deploy order from step 2. Permit2 lands at the same canonical address. `startBlock` stays at its old value, so delete it from the JSON first if the new chain starts lower.

## Public deployment

| Piece | Where |
|---|---|
| Site and API | Vercel project `qpay` (root `app/`), https://qrypt.money. The apex redirects to www. Deploy from the repo root, not `app/` |
| Recovery and push records | Private Vercel Blob store `qrypt-recovery`: `recovery/*` (Face ID recovery ciphertext), `push/*` (push subscriptions) |
| Push watcher | A machine we operate: `pnpm push-watcher`. It reads `.qpay/push.env` (VAPID keys) and `.env.local` (Blob token) |

Vercel environment variables:

| Variable | Value |
|---|---|
| `ONBOARD_KEY` | The onboard key `pnpm setup` funded |
| `SPONSOR_KEY` | The sponsor key whose address is `sponsor` in the deployment JSON |
| `QPAY_NODE_RPC` | Optional. Defaults to the `rpc` in the deployment JSON (`https://rpc.daisugi-devnet-0.ethpandaops.io`) |
| `BLOB_READ_WRITE_TOKEN` | From the connected Blob store |

`VITE_NODE_RPC` is optional and build-time. It defaults to `https://daisugi.fyi/rpc`. Don't point it at the ethpandaops RPC: that endpoint sends no CORS headers, so browsers can't call it.

To set a key without echoing it, pipe it from its file:

```sh
npx vercel env add SPONSOR_KEY production --force < .qpay/daisugi-sponsor.key
npx vercel env add ONBOARD_KEY production --force < .qpay/daisugi-onboard.key
npx vercel deploy --prod --yes   # from the repo root
```

The old hackathon variables `QPAY_FACTORY` and `VITE_ALT_RPC` are no longer read, and `/api/config` is gone. They can be removed.

**Payment notifications.** The watcher polls Daisugi for `Transfer` logs to subscribed accounts and sends Web Push. It reloads subscriptions from Blob every minute and deletes ones the push service reports gone (404 or 410). Its cursor is in `.qpay/push-watcher.json`. `.qpay/push.env` holds the VAPID key pair. Its public key must equal `VAPID_PUBLIC_KEY` in `app/src/lib/site.ts`. If you regenerate the pair, update that constant and redeploy, and every browser must subscribe again. Keep it running as a detached process:

```sh
nohup pnpm push-watcher > .qpay/push-watcher.log 2>&1 < /dev/null & disown
```

## Extension

- `pnpm --filter app build:extension` builds `extension/dist`. Load it unpacked. `pnpm --filter app dev:extension` rebuilds on change. Reload the extension in `chrome://extensions` after each build.
- `pnpm pack:extension` builds and zips `extension/dist` into `app/public/qrypt-extension.zip`, which the landing page serves. Run it after any change to the deployment JSON or the app code, then redeploy the site.
- The extension bundles the deployment JSON and calls `/api/onboard` and `/api/sponsor` on `VITE_API_BASE`, set at build time. It defaults to `https://www.qrypt.money`. Set it to build an extension that talks to another host.

## Checks

Run these after a deploy, a redeploy or a change to the frametx package:

```sh
(cd contracts/falcon && forge test)                     # 6 tests (needs pnpm build:contracts first)
pnpm check:api                                          # onboard twice (idempotent), sponsored payment, underpayment refused (422)
pnpm send 0x000000000000000000000000000000000000dEaD 1  # PASS: recipient +1, sponsor +fee, account ETH unchanged
pnpm send 0x000000000000000000000000000000000000dEaD 1 --tamper   # rejected at admission
pnpm check:atomic                                       # PASS: ATOMIC_BATCH undoes the batch
pnpm swap USDC tEUR 10
pnpm swap USDC ETH 10
pnpm swap tEUR ETH 5                                    # two hops through USDC
pnpm swap ETH USDC 0.001
pnpm swap USDC tEUR 1 --min-out-too-high                # reverts; only the gas fee is paid
```

`check:api` runs the API handlers in-process with the keys from `.qpay/`, so it tests the server path without Vercel.

Then the browser suites, with `pnpm app` running on port 5180:

```sh
pnpm test:web
pnpm test:swap
pnpm test:mobile
pnpm test:passkey
pnpm test:push          # starts its own push watcher; needs .qpay/push.env and the Blob token
pnpm --filter app build:extension && pnpm test:extension
```

Set `QRYPT_WALLET` (or `QRYPT_DAPP` for the extension suite) to run them against another host.

## Reading rejections

`explainRejection` in `packages/frametx/src/rpc.ts` turns the node's messages into plain language. The common ones:

| Node message | Meaning |
|---|---|
| `validation prefix frame reverted` | A VERIFY frame reverted: the Falcon signature, the sponsor's signature or the account check failed |
| `legacy nonce is not allowed` | The transaction has no `nonceKeys` list |
| nonce too low | The nonce was used. Refresh and retry |
| insufficient balance | The payer (the sponsor) can't cover the max fee. Top up the float |

A refusal from the sponsor comes back from `/api/sponsor` as HTTP 422 with the reason, before anything reaches the node.
