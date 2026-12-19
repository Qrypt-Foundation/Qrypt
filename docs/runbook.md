# Runbook

How to operate Qrypt on a Hegotá devnet. The network is one record, [`packages/protocol/src/networks.json`](../packages/protocol/src/networks.json), and `pnpm set-network` picks the active one (devnet-0 today, chain ID 705632405). The app, the API, the extension build and every script read that record. Live addresses are in `deployments/current.json`, a copy of the active network's deployment file (`deployments/705632405.json` for devnet-0). The [Daisugi runbook](#daisugi-runbook-archive) at the end is kept for the retired network.

## Switch the network

This is the procedure for moving to devnet-1. Nothing in the code names a network, so the switch is data plus a deploy. [ADR 0001](adr/0001-hard-switch-to-devnet-1.md) explains why every service moves at once.

1. **Watch for the launch.** Devnet-1's genesis and test release are at https://github.com/ethpandaops/hegota-devnets (`network-configs/`) and https://notes.ethereum.org/@ethpandaops/hegota-devnet-1. Its record in `networks.json` already holds the expected `rpc`, `explorer` and `faucet` URLs (the devnet-0 pattern with `devnet-1`). If the published URLs differ, edit them or pass `--rpc`.
2. **Flip the record.**
   ```sh
   pnpm set-network devnet-1 --check   # read-only: chain id, genesis, head, CREATE2 deployer
   pnpm set-network devnet-1
   ```
   The first run fills `chainId` and `genesisHash` from the RPC, so they must not be edited by hand. Later runs compare the RPC with the record and refuse a mismatch. If the network was relaunched, run it with `--refill`. It also copies `deployments/devnet-1.json` to `deployments/current.json` when that file exists. Until it does, anything that imports the deployment refuses to start on a chain-id mismatch, which is the intended failure.
3. **Fund the keys.** Run the checklist, which sends nothing:
   ```sh
   npx tsx scripts/deploy-hegota.ts --funding
   ```
   It prints the deployer, sponsor and onboard addresses, their balances and how much test ETH each needs. Send it from the faucet. A new network wants a new deployer key: pass `--deployer-key .qpay/hegota-1-deployer.key` to this and the next command (a missing file is created, and `.qpay/` stays out of git). The sponsor and onboard keys can stay the same files.
4. **Deploy.**
   ```sh
   pnpm build:contracts
   npx tsx scripts/deploy-hegota.ts --deployer-key .qpay/hegota-1-deployer.key --verify
   ```
   It checks for the Arachnid CREATE2 deployer and replays its presigned transaction if the chain lacks it (it fails with a report if the chain refuses a transaction without a chain id), deploys test USDC, tEUR, Permit2, Uniswap v4 and both pools, and writes `deployments/devnet-1.json` and `deployments/current.json`.
5. **Set the server keys on Vercel**, from the key files, so no key reaches the terminal or the shell history:
   ```sh
   printf '%s' "$(tr -d '\n' < .qpay/hegota-sponsor.key)" | npx vercel env add SPONSOR_KEY production --sensitive --yes
   printf '%s' "$(tr -d '\n' < .qpay/hegota-onboard.key)" | npx vercel env add ONBOARD_KEY production --sensitive --yes
   ```
   If a variable already exists, remove it first (`npx vercel env rm NAME production --yes`). Unset `QPAY_NODE_RPC` unless it points at devnet-1.
6. **Run the suites** against a local dev server (see [Run the checks](#run-the-checks)): `pnpm test:hegota:live`, `pnpm check:api`, then the browser suites, then `pnpm pack:extension`.
7. **Restart the push watcher** (see below). Its cursor stores the chain id, so it starts from the new head. It refuses to start if the RPC's chain id or genesis does not match the record.
8. **Push.** Commit `networks.json`, `deployments/` and the repacked extension zip, push to main, wait for the Vercel deploy, then run `pnpm check:deployed` and the browser suites against https://www.qrypt.money.

What follows the record: the wallet vault binding (chain id and genesis), the `/api/hegota` relay (one upstream), `/api/onboard` and `/api/sponsor`, the dapp connect provider and the extension's manifest host permissions and chain id, the inspector's network and RPC, the faucet and explorer links, and the landing page's chain id. Devnet-0 services stop with the switch. What still needs a hand edit: the landing page's example transactions, which are devnet-0 blocks.

Never print, paste or commit a key. Everything in `.qpay/` is a disposable devnet key and stays out of git.

## Check the chain is alive

```sh
pnpm test:hegota:live
```

It pins the genesis and the CREATE2 deployer and checks that the head is fresh. To check Qrypt's contracts and pools as well, run the read-only verify:

```sh
npx tsx scripts/deploy-hegota.ts --verify
```

It prints `code` or `NO CODE` for each contract, the price and liquidity of both pools, and two quotes. `pnpm test:hegota:live` also checks that every address in `deployments/current.json` has code. The explorer and faucet URLs are in `networks.json`; for devnet-0 they are https://dora.hegota-devnet-0.ethpandaops.io and https://faucet.hegota-devnet-0.ethpandaops.io.

## Keys

`scripts/lib/hegota-live.ts` creates each key under `.qpay/` on first use.

| Key | File | Used by | Needs test ETH |
| --- | --- | --- | --- |
| Deployer | `.qpay/hegota-deployer.key` | `scripts/deploy-hegota.ts` | Yes. Deploys, the 1 ETH in the ETH/USDC pool, and gas |
| Sponsor | `.qpay/hegota-sponsor.key` | `/api/sponsor` (`SPONSOR_KEY`) | Yes. It pays every sponsored transaction, up to 0.01 ETH each |
| Onboard | `.qpay/hegota-onboard.key` | `/api/onboard` (`ONBOARD_KEY`) | Yes. Two type-2 transactions per new account |

`deploy-hegota.ts` prints a funding checklist with all three addresses and balances before it sends anything (`--funding` stops there), but it does not top them up. Fund them from the faucet or with a plain transfer from the deployer. Pass `--deployer-key`, `--sponsor-key` or `--onboard-key` to read a role from another file. When the sponsor runs dry, `/api/sponsor` returns HTTP 503. When the onboard key runs dry, `/api/onboard` fails.

The deployment file's `sponsor` and `onboard` addresses come from these files. `SPONSOR_KEY` and `ONBOARD_KEY` on Vercel must be the same keys. Both APIs return HTTP 500 when a key does not match its address.

## Deploy the contracts

Build first. The script reads `MockUSDC` and `MockToken` from `contracts/out` and the Uniswap artifacts from `node_modules/@uniswap`.

```sh
pnpm install
pnpm build:contracts
```

1. **Fund the deployer.** Run `npx tsx scripts/deploy-hegota.ts` once. It prints the deployer address and balance first. Send it test ETH.
2. **Deploy.**
   ```sh
   npx tsx scripts/deploy-hegota.ts
   ```
   It deploys test USDC, tEUR, Permit2 at its canonical address, and the Uniswap v4 stack, and checks the Arachnid CREATE2 deployer first. It seeds the USDC/tEUR pool at 0.05% and the ETH/USDC pool at 0.30%, then writes the network's deployment file (`deploymentFile` in `networks.json`) and `deployments/current.json`. Every step checks the chain first, so a rerun skips what exists. PoolManager's address depends on the deployer key, which owns it.
3. **Verify.** Run it again with `--verify`. Add `--swap` to also swap 10 USDC for tEUR from the deployer.
4. **Ship.** Commit the deployment files, redeploy the site, and rebuild the extension. The app and the API bundle `deployments/current.json`.

User accounts are not deployed here. `/api/onboard` deploys each one when its user signs up.

## Set the server keys on Vercel

Pipe each key from its file, so it never appears in the terminal or the shell history:

```sh
printf '%s' "$(tr -d '\n' < .qpay/hegota-sponsor.key)" | npx vercel env add SPONSOR_KEY production --sensitive --yes
printf '%s' "$(tr -d '\n' < .qpay/hegota-onboard.key)" | npx vercel env add ONBOARD_KEY production --sensitive --yes
npx vercel deploy --prod --yes   # from the repo root
```

`vercel env add` refuses a name that already exists: run `npx vercel env rm NAME production --yes` first.

| Variable | Value |
| --- | --- |
| `SPONSOR_KEY` | The key whose address is `sponsor` in the manifest |
| `ONBOARD_KEY` | The key whose address is `onboard` in the manifest |
| `BLOB_READ_WRITE_TOKEN` | From the connected Blob store. Recovery and push need it. |
| `QPAY_NODE_RPC` | Optional. Defaults to `rpc` in `networks.json`. The relay, the API and the push watcher all use it |

| Piece | Where |
| --- | --- |
| Site and API | Vercel project `qpay` (root `app/`), https://qrypt.money. The apex redirects to www. Deploy from the repo root, not `app/`. |
| Recovery and push records | Private Vercel Blob store `qrypt-recovery`: `recovery/*` and `push/*` |
| Push watcher | A machine we operate. See [Run the push watcher](#run-the-push-watcher). |

## Run the checks

Offline:

```sh
pnpm test:hegota          # signer and encoding vectors
pnpm test:hegota:client   # reference client, including the 19 account v2 cases
```

Against the live devnet, without a browser:

```sh
pnpm check:api
```

`check:api` runs the API handlers in-process with `SPONSOR_KEY` and `ONBOARD_KEY` loaded from `.qpay/`, and never prints them. It checks the relay allowlist, onboarding twice, sponsor refusals, a sponsored payment and a sponsored first spend that both land on chain, and recovery and push authorization. Without `BLOB_READ_WRITE_TOKEN` in `.env.local`, recovery and push check only the authorization decision.

The browser suites drive the real UI against the live devnet. Start a dev server with the keys read from their files:

```sh
SPONSOR_KEY="$(cat .qpay/hegota-sponsor.key)" ONBOARD_KEY="$(cat .qpay/hegota-onboard.key)" \
  pnpm --filter app exec vite --port 5180
```

Then, in another terminal:

```sh
pnpm test:phrase                # recovery phrase derivation against the lean-sphincs #117 vectors (offline)
npx tsx scripts/e2e-hegota.ts   # 24 words verified on create, onboard, sponsored USDC payment, mint, self-paid ETH,
                                # Rotate key, new-key payment, dapp signMessage, legacy v1 move
pnpm test:web                   # desktop dashboard, activity, restore from the phrase in a fresh browser, Add account
pnpm test:replace-phrase        # Replace recovery phrase: atomic sweep, an unlisted token left behind, old phrase restored
pnpm test:mobile                # phone viewport, pay link paid with the fee in test USDC
pnpm test:swap                  # atomic USDC to tEUR swap, then a failing swap that rolls back
pnpm test:passkey               # passkey recovery (the phrase sealed under the passkey), before and after Rotate key
pnpm test:push                  # notification subscription signed by the account key, forged one refused
```

`QRYPT_ONLY=legacy` runs only the legacy part of `e2e-hegota.ts`. Set `QRYPT_WALLET` to run the suites against another host. Each suite sends live devnet transactions and spends the sponsor's test ETH.

## Run the push watcher

The watcher reads new `Transfer` logs to subscribed accounts on the active Hegotá network, for test USDC, tEUR and ETH through EIP-7708, and sends Web Push. It reloads subscriptions from Blob every minute and deletes those the push service reports gone. It reads the VAPID keys from `.qpay/push.env` and the Blob token from `.env.local`, and keeps its cursor in `.qpay/push-watcher.json`. The VAPID public key must equal `VAPID_PUBLIC_KEY` in `app/src/lib/site.ts`. If you regenerate the pair, update that constant and redeploy, and every browser must subscribe again.

```sh
nohup pnpm push-watcher > .qpay/push-watcher.log 2>&1 < /dev/null & disown
```

After downtime it catches up at most 1,000 blocks, so it does not notify about old payments.

## Extension

- `pnpm --filter app build:extension` builds `extension/dist`. Load it unpacked, and reload it in `chrome://extensions` after each build.
- `pnpm pack:extension` builds and zips `extension/dist` into `app/public/qrypt-extension.zip`, which the landing page serves. Run it after any change to the manifest or the app code, then redeploy the site.
- The extension calls `/api/onboard` and `/api/sponsor` on `VITE_API_BASE`, set at build time. It reads the chain directly from the upstream RPC.

## Read a refusal

| Where | Response | Meaning |
| --- | --- | --- |
| `/api/sponsor` | 422 with a reason | The policy or a chain check refused the transaction. Nothing reached the node. |
| `/api/sponsor` | 409 stale nonce | Another transaction landed first. Rebuild and sign again. |
| `/api/sponsor` | 503 | The sponsor is out of test ETH. Fund it. |
| `/api/sponsor`, `/api/recovery`, `/api/push` | 502 | The API could not read the chain |
| `/api/recovery`, `/api/push` | 401 | The key did not sign the request or no longer controls the account |
| Node | `frame validation prefix exceeds gas limit` | The PROOF and VERIFY budgets total more than 100,000 gas |

## Daisugi runbook (archive)

Everything below describes the retired Daisugi network.

How to operate Qrypt on Daisugi (chain id 701563864). Live addresses are in `deployments/701563864.json`.

### Check the chain is alive

```sh
curl -s -X POST -H 'content-type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' https://rpc.daisugi-devnet-0.ethpandaops.io
```

Run it twice a few seconds apart. The block number should go up. The explorer is https://explorer.daisugi.fyi.

To check our contracts are still there, `eth_getCode` on `verifier`, `usdc` and `account` from the deployment JSON should return code, not `0x`.

### Keys

| Key | File | Used by | Needs ETH |
|---|---|---|---|
| Deployer | `.qpay/daisugi-deployer.key`, or `QPAY_DEPLOYER_KEY` | `pnpm setup`, `pnpm deploy:uniswap` | Yes. It pays for deploys, the floats, and the 3 ETH in the ETH/USDC pool |
| Sponsor | `.qpay/daisugi-sponsor.key` | `/api/sponsor` (`SPONSOR_KEY`), CLI scripts | Yes. `pnpm setup` tops it up to 4 ETH when it drops below 2 |
| Onboard | `.qpay/daisugi-onboard.key` | `/api/onboard` (`ONBOARD_KEY`) | Yes. `pnpm setup` tops it up to 1 ETH when it drops below 0.5 |
| Demo account | `.qpay/falcon-seed.hex` | `pnpm send`, `pnpm swap`, `pnpm check:atomic` | No. It's a Falcon account that pays gas in USDC |

Each file is created on first use. `pnpm setup` writes the sponsor's address into the deployment JSON as `sponsor`. The `SPONSOR_KEY` on Vercel must be the same key, or the sponsor signs for an address the transactions don't name and every send fails. The same goes for `ONBOARD_KEY` and the onboard key that `pnpm setup` funded.

### Deploy order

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

### Funding the floats

Rerun `pnpm setup`. It only sends ETH to the sponsor or onboard key when that key is under half its target. Nothing else changes if the contracts exist.

To see the balances without changing anything, call `eth_getBalance` on `sponsor` from the deployment JSON and on the onboard address `pnpm setup` prints.

When the sponsor runs dry, expect the mempool to refuse sends because the payer can't cover the max fee. When the onboard key runs dry, `/api/onboard` returns 502.

### Redeploying a contract

CREATE2 addresses follow from the initcode. Change a contract and rebuild, and `pnpm setup` deploys it at a new address. Unchanged contracts keep theirs.

- **New verifier.** New accounts get new addresses, because the verifier address is part of the account's initcode. Existing accounts keep using the verifier in their slot 0 until they call `setVerifier` themselves.
- **New account code.** `accountCode` and `accountCodeHash` change. The sponsor only co-signs for senders whose code hash matches, so existing accounts stop being sponsored, and every user gets a new address. The app keys its saved account by code hash and verifier, so users go through onboarding again. Their Falcon key is reused.
- **New MockUSDC.** Balances start from zero. Rerun `pnpm deploy:uniswap` too, so new pools are made against the new token.

After any redeploy: commit `deployments/701563864.json`, redeploy the site, and rebuild the extension.

If Daisugi is reset, every contract and balance is gone. Fund the deployer again and run the deploy order from step 2. Permit2 lands at the same canonical address. `startBlock` stays at its old value, so delete it from the JSON first if the new chain starts lower.

### Public deployment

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

### Extension

- `pnpm --filter app build:extension` builds `extension/dist`. Load it unpacked. `pnpm --filter app dev:extension` rebuilds on change. Reload the extension in `chrome://extensions` after each build.
- `pnpm pack:extension` builds and zips `extension/dist` into `app/public/qrypt-extension.zip`, which the landing page serves. Run it after any change to the deployment JSON or the app code, then redeploy the site.
- The extension bundles the deployment JSON and calls `/api/onboard` and `/api/sponsor` on `VITE_API_BASE`, set at build time. It defaults to `https://www.qrypt.money`. Set it to build an extension that talks to another host.

### Checks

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
pnpm test:replace-phrase   # needs `forge build --root contracts` for the throwaway token
pnpm test:swap
pnpm test:mobile
pnpm test:passkey
pnpm test:push          # starts its own push watcher; needs .qpay/push.env and the Blob token
pnpm --filter app build:extension && pnpm test:extension
```

Set `QRYPT_WALLET` (or `QRYPT_DAPP` for the extension suite) to run them against another host.

### Reading rejections

`explainRejection` in `packages/frametx/src/rpc.ts` turns the node's messages into plain language. The common ones:

| Node message | Meaning |
|---|---|
| `validation prefix frame reverted` | A VERIFY frame reverted: the Falcon signature, the sponsor's signature or the account check failed |
| `legacy nonce is not allowed` | The transaction has no `nonceKeys` list |
| nonce too low | The nonce was used. Refresh and retry |
| insufficient balance | The payer (the sponsor) can't cover the max fee. Top up the float |

A refusal from the sponsor comes back from `/api/sponsor` as HTTP 422 with the reason, before anything reaches the node.
