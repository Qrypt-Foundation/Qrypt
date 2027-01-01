# Runbook

How to operate Qrypt on a Hegotá devnet. The network is one record in [`networks.json`](../packages/protocol/src/networks.json), and `pnpm set-network` picks the active one. The app, the API, the extension and every script read that record. Contract addresses are in `deployments/current.json`, a copy of the active network's deployment file. The [Daisugi runbook](#daisugi-runbook-archive) at the end is kept for the retired network.

Never print, paste or commit a key. Everything in `.qpay/` is a disposable devnet key and stays out of git.

## Switch the network

Use this for devnet-1, for a relaunch, and again for the next devnet. The order matters: each step needs the one before it. It works from a clean clone. [ADR 0001](adr/0001-hard-switch-to-devnet-1.md) explains why every service moves at once.

Two rules hold for the whole procedure:

- **One production deployment.** Our Vercel project is on the Hobby plan, where a rollback reaches only the deployment that was live just before. A second push to `main` uses that place up. Set every environment variable before the merge, and push nothing to `main` until step 10 is done. Never use "Promote to Production" on a preview: it makes a production deployment of that commit, and an old commit may lack the checks below.
- **Red is a stop.** The CI job "Do not merge until this passes" and Vercel's production build run the same check. A refused production build leaves the live deployment alone.

### 1. Compare the released spec, the clients and the code

Do this before anything else. A devnet that changed one constant makes every transaction invalid, and nothing later in this list explains why.

1. Read the devnet's page (devnet-1: https://notes.ethereum.org/@ethpandaops/hegota-devnet-1) for the EIP commits and the execution-specs test release it pins. Read the "known discrepancy" notes too: the EIP text and the release can differ, and the clients follow the release.
2. Compare each row with the code. Fill the last column from the release, not from memory.

   | Rule | In the code | Devnet-1 (`tests-hegota-devnet@v1.0.0`, `370d8cba`) |
   | --- | --- | --- |
   | Signing hash | `sigHash40` in `packages/protocol/src/hegota.ts` | SHAKE256, 40 bytes, over `0x06` and the RLP. A proof frame counts as `flags \| 0x40` and `claim \|\| uint32be(len(proof))`. |
   | Transaction hash | `txHash`, same file | First 32 bytes of the signing hash |
   | Base cost of a frame transaction | `FRAME_TX_INTRINSIC_COST` | 12,000 (the EIP text says 9,000) |
   | Data floor | `FLOOR_GAS_PER_BYTE`, `PROOF_FLOOR_GAS_PER_BYTE` | 64 gas per byte, 48 for the bytes of a protocol proof |
   | leanSPHINCS | `packages/lean/hegota/scheme.ts` | 40-byte key and message, 6,772-byte signature, 23,500 gas, verifier `0x…81a3` |
   | `target` of a frame | `tx-v3.ts` | May be empty, which means the sender |
   | Opcodes of account v3 | `packages/protocol/src/hegota-account/v3.ts` | `HASCLAIM(verifier, offset, length)`, `TXPARAM 0x0A`, `FRAMEPARAM 0x02` and `0x06`, `APPROVE` |
   | Public mempool | `prefixExecution` in `tx-v3.ts`, [ADR 0005](adr/0005-the-gas-station-takes-a-signed-transaction.md) | Proofs, an optional expiry frame, then one VERIFY by the sender with flags 3. At most 100,000 gas. |

3. Point `spikes/hegota-client/devnet1/setup.sh` at the new release and run the reference client. It must pass with no patch to the client:
   ```sh
   pnpm install --frozen-lockfile
   pnpm test:hegota:client:devnet1
   pnpm test:offline unit
   ```
4. Compare the client versions with the ones [known to work](../spikes/local-devnet1/README.md#clients-that-work). Run a new one locally first: `pnpm devnet:local geth`, then `pnpm check:mempool`.

If a rule changed, fix the code and start again here. If the account's code has to change, that is a new account version: raise `ACCOUNT` in `app/scripts/check-release.mjs`, and `account` in the new network's record.

Devnet-2 is loosely aimed at 14 January 2027, and **this version cannot sign for it**. ACDE accepted SSZ hashes on 29 December and [EIP-8141 changed on 30 December](https://github.com/ethereum/EIPs/blob/b02c5f5f/EIPS/eip-8141.md):

| Rule | Devnet-1 | Devnet-2, as merged on 30 December |
| --- | --- | --- |
| Signing and transaction hash | SHAKE256 over RLP | SSZ tree hash under `DOMAIN_FRAME_TX` |
| `target` of a frame | May be empty, and Qrypt leaves it empty | Must be 20 bytes |
| Data floor | Over the RLP length | 64 gas for each of `70 + len(data)` bytes, 48 for proof bytes |
| Elided flag `0x40` | Used in the hash | Gone |
| Base cost | 12,000 | 9,000 |

Account v3's opcodes stay. It needs new code for the transaction, a new `envelope` in `profiles.ts`, `check-release.mjs` and its own record in `networks.json`, and this whole procedure. A production build is refused while the record's `envelope` and the code's differ.

### 2. Prepare the checkout and the keys

```sh
git clone https://github.com/Qrypt-Foundation/Qrypt && cd Qrypt    # or a clean checkout of the branch
pnpm install --frozen-lockfile
pnpm build:contracts                                               # needs Foundry
```

Sign in to Vercel and link the checkout, so that the commands in steps 6 and 9 and in [Roll back](#roll-back) know the project. Do it now, not during an incident:

```sh
npx vercel login
npx vercel link --yes --project qpay                               # from the repo root. Writes .vercel/, which stays out of git.
npx vercel inspect www.qrypt.money                                 # must print the live deployment
```

Put the sponsor and onboard key files in `.qpay/` (`hegota-sponsor.key`, `hegota-onboard.key`, mode 600), or set `QRYPT_QPAY` to the directory that has them. A script that finds no key file creates a new key and says so. For the sponsor and the onboarding key that is not what you want here, because Vercel must hold the same ones.

### 3. Set the network

```sh
pnpm set-network devnet-1 --check   # reads only
pnpm set-network devnet-1
```

The first run fills `chainId` and `genesisHash` from the RPC. It refuses an RPC that serves another network we know, and compares what the RPC serves with two outside sources:

- **The announced chain ID**, `plannedChainId` in the record. A plan can change: devnet-1 launched as 702633016, not the 705537178 of its first infrastructure pull request. If the operators confirm another one, pass `--chain-id`. Their checkpoint sync host names it as `DEPOSIT_CHAIN_ID` under `/eth/v1/config/spec`.
- **The published config**, `published` in the record: the chain ID and the genesis hash in the operators' repository. If it is not there yet, take the genesis hash from the consensus side and pass `--genesis`: it is `parent_block_hash` in `/eth/v2/beacon/blocks/genesis` on the checkpoint sync host.

If the RPC, explorer or faucet URL differs from the record, edit the record or pass `--rpc`. After a relaunch, run it with `--refill`. The old deployment file is then ignored, even if the chain ID is the same, and the next deploy sets a new start block.

From here until step 5 the app does not build and the API refuses to start, because the network has no deployment.

### 4. Fund the keys and check the mempool

```sh
pnpm deploy:hegota --funding --deployer-key .qpay/hegota-1-deployer.key
```

It sends nothing. It prints the deployer, sponsor and onboard addresses, their balances and what each needs. Use the faucet it names. Give each network its own deployer key: a missing file is created. 

- **Deployer:** what the list asks, and 0.05 test ETH more for the mempool checks below. Each check costs a few thousandths.
- **Sponsor:** a few days of its budget and no more. The default budget is 0.05 test ETH a day, so the list asks for 0.2. [Fund the sponsor](#fund-the-sponsor) says why.
- **Onboard:** what the list asks.

Then ask a node whether it takes Qrypt's transactions:

```sh
pnpm check:mempool --rpc <the record's rpc> --deployer-key .qpay/hegota-1-deployer.key
```

It sends a self-paid frame transaction from a throwaway account v3. **It must pass.** The gas station's transactions begin with the same frames, so a node that refuses this one refuses every Qrypt payment. If it fails, go back to step 1. The public RPC spreads calls over several clients, so run it three or four times. `validation-prefix simulation timed out` is a cold Nethermind node: run it again.

It then tries the sponsor's `pay` frame. A refusal is expected and changes nothing. An acceptance is no reason to set `SPONSOR_MODE=pay` either: one node may take what its peers will not carry.

### 5. Deploy the contracts

```sh
pnpm deploy:hegota --deployer-key .qpay/hegota-1-deployer.key
pnpm deploy:hegota --verify
```

See [Deploy the contracts](#deploy-the-contracts). It writes the network's deployment file and `deployments/current.json`. `--verify` needs no key.

### 6. Set the environment on Vercel

Go through [the table](#environment-variables). For the switch to devnet-1:

- `SPONSOR_KEY` and `ONBOARD_KEY` must be the keys whose addresses are in the deployment file.
- Remove `QPAY_NODE_RPC`, or point it at the new network.
- Leave `SPONSOR_MODE` unset, or set it to `station`.
- Remove `STATION_ENABLED`, `STATION_TOPUP_WEI` and `STATION_BELOW_WEI` if they exist. Nothing reads them.
- The Blob store must be connected for Production (`BLOB_READ_WRITE_TOKEN` or `BLOB_STORE_ID`).
- **Settings, Environment Variables, Enable access to System Environment Variables** must be on. Without it the build cannot tell a preview from production, and refuses both.

A change here reaches only deployments made after it. The live site keeps the values it was built with.

### 7. Run the suites on your machine

```sh
pnpm test:hegota:live
QRYPT_REQUIRE_LIVE=1 pnpm check:api
```

A run of all suites makes about 14 wallets, and one network gets 5 a day, so start the dev server with `ONBOARD_IP_LIMIT=100` and `BLOB_READ_WRITE_TOKEN=` (empty, so that it counts in memory and not in the real store). The last line of `check:api` must be `PASS`. With `QRYPT_REQUIRE_LIVE=1` a skipped live half fails, and so does a missing `BLOB_READ_WRITE_TOKEN` in `.env.local`, because then the real store was not tried. Without it, the last line says `SKIPPED` and the exit code is still 0. Then start a dev server and run the browser suites, as [Run the checks](#run-the-checks) describes.

### 8. Commit the switch and wait for green

```sh
git add packages/protocol/src/networks.json deployments
git commit -m "Switch to Hegotá devnet-1" && git push       # to the pull request's branch, not to main
```

Every CI job must be green, "Do not merge until this passes" included. Open the Vercel preview and check that the landing page, `/app` and `/inspect` load. Its build log must not contain `NOT FOR PRODUCTION`.

### 9. Note the way back, then merge

```sh
npx vercel inspect www.qrypt.money     # the deployment that is live now
```

Write its `dpl_…` ID and URL in the pull request. That is the [rollback](#roll-back) target. It needs the old network, so check that its RPC still answers with fresh blocks. If it does not, there is no way back. Then merge, once.

### 10. Check production

```sh
pnpm check:deployed                                         # makes 1 wallet
QRYPT_WALLET=https://www.qrypt.money npx tsx scripts/e2e-hegota.ts   # 1
QRYPT_WALLET=https://www.qrypt.money pnpm test:web                   # 2
QRYPT_WALLET=https://www.qrypt.money pnpm test:passkey               # 1
```

That is all that one network may make in a day. Run no other suite against production on the same day.

Download the extension from the site and check that its version and network are the new ones. Then restart the [push watcher](#run-the-push-watcher) from the new checkout. If something is wrong and the fix is not obvious, roll back first and look for the cause after.

Tell people who use the extension to install the new one and remove the old one. An old one gets no update by itself, and its new wallets are refused with a sentence that says so.

Once a rollback is no longer wanted, delete what the version before devnet-1 left in the Blob store: `recovery/<id>.json` and `push/<account>/<hash>.json`. Nothing reads them. Keep `recovery/<id>/records.json`, `recovery/index.json` and `push/subscriptions.json`.

Only now may anything else go to `main`.

## Roll back

Use Vercel's Instant Rollback. It points the domains at the previous deployment without a build, so it takes seconds and brings that deployment's code, network and environment values back together ([Vercel: Instant Rollback](https://vercel.com/docs/instant-rollback)).

```sh
npx vercel rollback <the dpl_… ID or URL from step 9>
npx vercel rollback status qpay
npx vercel inspect www.qrypt.money                     # must show the old deployment
```

The checkout must be [linked](#2-prepare-the-checkout-and-the-keys). If it is not, use the dashboard: the project's Production Deployment tile, **Instant Rollback**.

Do **not** use these instead:

- `pnpm set-network devnet-0`. It puts today's code on a network that cannot run it. The production build refuses it.
- `vercel promote` on the old deployment. Vercel promotes a deployment once. For one that has been live, "you must do a rollback to it" ([Vercel: Promoting deployments](https://vercel.com/docs/deployments/promoting-a-deployment)).

What to know about it:

- **It reaches one deployment back.** "Hobby users can roll back to the immediately previous deployment." If a second production deployment went out after the switch, the old network's site is out of reach.
- **It works only while the old network is up**, and while the sponsor and onboard keys still hold test ETH there. Do not empty them at the switch.
- **Users keep their wallets.** The two versions store their vaults under different names and never delete each other's, so the old site opens the old wallet again. Checked on 23 December 2026 with both builds on one origin: a wallet made with the devnet-0 site (`28c689a`) still unlocked there after a visit to the devnet-1 one.
- **Stop the new push watcher. Start the old one only after moving `push/subscriptions.json` out of the store**, because it reads every blob under `push/` as one subscription and stops at that one. Put the file back before the new version returns. Then start it from the old checkout. The old one lists the store every minute, which uses up a month of Hobby's writes and listings in a day and a half, so set `QRYPT_PUSH_REFRESH_MS=3600000` for it. Its cursor names its chain.
- Installed extensions do not roll back. A new extension cannot use the old API, so tell its users.

**Domain assignment is off afterwards.** Vercel stops giving the production domains to new deployments, so a later push to `main` builds but does not go live. That is useful while you fix the problem. To leave this state:

1. Merge the fix. Its production build must succeed and is then only staged.
2. Test the staged deployment at its own URL.
3. Promote it: `npx vercel promote <its URL>`. This also turns domain assignment back on.
4. Check that `npx vercel inspect www.qrypt.money` shows it, and that the project no longer says it is rolled back.

We have not rehearsed the Vercel side on the live project, because that would replace the production site.

## Check the chain is alive

```sh
pnpm test:hegota:live
pnpm deploy:hegota --verify
```

The first pins the chain ID, the genesis and the CREATE2 deployer, checks that the head is fresh, and checks that every address in `deployments/current.json` has code. The second is a read-only look at Qrypt's contracts. It needs no key and writes nothing. It prints `code` or `NO CODE` for each contract, the deployer (the owner of the PoolManager), the price and liquidity of both pools, two quotes, and what the sponsor and the onboarding key hold. After `pnpm build:contracts` it also compares the addresses with what this source would deploy.

## Keys

The scripts create each key under `.qpay/` on first use, and print a line when they do.

| Key | File | Used by | Needs test ETH |
| --- | --- | --- | --- |
| Deployer | `.qpay/hegota-deployer.key`, on devnet-1 `.qpay/hegota-1-deployer.key` | `scripts/deploy-hegota.ts` | Yes. Deploys, the 1 ETH in the ETH/USDC pool, and gas |
| Sponsor | `.qpay/hegota-sponsor.key` | `/api/station` and `/api/sponsor` (`SPONSOR_KEY`) | Yes. It sends the top-ups. Keep a few days of its daily cap on it and no more: see [Fund the sponsor](#fund-the-sponsor) |
| Onboard | `.qpay/hegota-onboard.key` | `/api/onboard` and `/api/faucet` (`ONBOARD_KEY`) | Yes. One transaction at sign-up, one at the first payment, and the test ETH accounts ask for |

`pnpm deploy:hegota --funding` prints all three addresses and balances and sends nothing. Pass `--deployer-key`, `--sponsor-key` or `--onboard-key` to read a role from another file. When the sponsor runs dry, accounts without test ETH cannot pay. The onboard key also gives accounts their test ETH (`/api/faucet`): 0.01 each, once a day, 0.3 a day in all, and never its last 0.3. **The network's own faucet cannot do that. It refuses every address that has code, which a Qrypt account has from its first payment on.** Link to it only before that, as the wallet does. When the onboard key runs dry, nobody can create a wallet. [`watch.yml`](../.github/workflows/watch.yml) looks at both once a day and fails when one is low, when the chain stands still or when it was started again. `node scripts/check-funds.mjs` does the same by hand.

### Fund the sponsor

**The sponsor's own balance is the last bound on what it can lose.** Keep three or four days of `SPONSOR_DAILY_CAP_WEI` on it, 0.15 to 0.2 test ETH by default, and top it up when a day's worth is left. Everything softer can be got around:

- The daily cap is shared by all function instances through one record in the Blob store. While the store does not answer, each new instance starts its own count, so a day can cost more than one cap.
- The shares per account and per network are counted in each instance's memory.
- An instance that was running sees a refill and does not count it as new allowance. One that starts later the same day cannot, and allows at most about 1,670 transfers that day (each counts as 0.00003 ETH). Refill just after 00:00 UTC when you can.

**Anyone can use up a free sponsor.** Wallets and test USDC cost nothing, so a person with ten network addresses can take a whole day's cap, and the station then answers `sponsor-cap` until midnight UTC. The loss is one day of sponsorship and that day's test ETH. No limit here prevents it. Accounts that hold test ETH keep working.

The deployment file's `sponsor` and `onboard` addresses come from these files. Both APIs return HTTP 500 when a key on Vercel does not match its address.

## Deploy the contracts

**On devnet-1 always pass `--deployer-key .qpay/hegota-1-deployer.key`.** The Uniswap addresses depend on the deployer, so the default key would deploy a second set and overwrite the deployment file.

The script reads `MockUSDC` and `MockToken` from `contracts/out` and the Uniswap artifacts from `node_modules/@uniswap`.

```sh
pnpm install --frozen-lockfile
pnpm build:contracts
pnpm deploy:hegota --funding     # who needs how much
pnpm deploy:hegota               # deploy, seed, write the manifest, verify
```

- It checks for the Arachnid CREATE2 deployer and replays its presigned transaction if the chain lacks it. If it cannot, it stops and says what to ask the devnet's operators for.
- It deploys test USDC, tEUR, Permit2 at its canonical address and the Uniswap v4 stack, and seeds the USDC/tEUR pool at 0.05% and the ETH/USDC pool at 0.30%.
- It writes the network's deployment file and `deployments/current.json`, with the genesis they belong to.
- Every step looks at the chain first, so a rerun skips what exists. The PoolManager's address depends on the deployer key, which owns it: use the same key every time on one network.
- Add `--swap` to also swap 10 USDC for tEUR from the deployer.

User accounts are not deployed here. `/api/onboard` deploys each one when its user signs up.

## Environment variables

Set these on the Vercel project, for Production. Amounts are in wei.

| Variable | Needed | Default | What it does |
| --- | --- | --- | --- |
| `SPONSOR_KEY` | yes | | The key whose address is `sponsor` in the deployment file |
| `ONBOARD_KEY` | yes | | The key whose address is `onboard` in the deployment file |
| `BLOB_READ_WRITE_TOKEN` | yes | | From the connected Blob store. Onboarding counts its limit there, recovery and push keep their records there, and the sponsor's daily cap keeps where the day began. Payments go on without it, but then [each instance counts its own cap](#fund-the-sponsor). |
| `SPONSOR_MODE` | no | `station` | `station`, `pay` or `off`. See [Gas sponsorship](architecture.md#gas-sponsorship). |
| `SPONSOR_MAX_FEE_WEI` | no | 0.0002 ETH | The highest maximum fee of one sponsored transaction |
| `SPONSOR_DAILY_CAP_WEI` | no | 0.05 ETH | What the sponsor may spend per UTC day |
| `SPONSOR_ACCOUNT_DAILY_WEI` | no | a tenth of the cap | What one account may take of it, per instance |
| `SPONSOR_IP_DAILY_WEI` | no | a tenth of the cap | What one network (an IPv4 address or an IPv6 /64) may take of it, per instance. By default 0.005 ETH, about 160 payments from accounts that hold no ETH |
| `ONBOARD_IP_LIMIT` | no | 5 | Starter grants per network and UTC day, counted in the Blob store under a hash keyed with `ONBOARD_KEY` |
| `RECORDS_IP_LIMIT` | no | 40 | Recovery and notification records per network and UTC day, per instance. An account writes at most 10 |
| `LIMITS_PREFIX` | no | `limits` | Where the counts are kept in the Blob store. For tests. |
| `QPAY_NODE_RPC` | no | `rpc` in `networks.json` | The node behind the relay, the API and the push watcher |

Set a key from its file, so that it reaches neither the terminal nor the shell history:

```sh
tr -d '\n' < .qpay/hegota-sponsor.key | npx vercel env add SPONSOR_KEY --project qpay --environment production --sensitive --force --yes
tr -d '\n' < .qpay/hegota-onboard.key | npx vercel env add ONBOARD_KEY --project qpay --environment production --sensitive --force --yes
npx vercel env ls production     # names only
```

`--force` replaces a value that exists. Remove a variable in the dashboard, under the project's Settings. A new value needs a new deployment.

**The gas station needs** `SPONSOR_KEY`, test ETH on the sponsor's address, and an RPC that shows its transfers. To stop it, set `SPONSOR_MODE=off` and redeploy: accounts with test ETH still pay for themselves.

| Piece | Where |
| --- | --- |
| Site and API | Vercel project `qpay` (root `app/`), https://qrypt.money. The apex redirects to www. A push to `main` deploys it. |
| Recovery and push records | Private Vercel Blob store `qrypt-recovery`: `recovery/*` and `push/*` |
| Push watcher | A machine we operate. See [Run the push watcher](#run-the-push-watcher). |

## Vercel limits

The project is on the Hobby plan.

**Function requests.** Hobby includes 1,000,000 a month ([Vercel: Functions pricing](https://vercel.com/docs/functions/usage-and-pricing)). Past that Vercel can pause the whole team: every page answers `503 DEPLOYMENT_PAUSED`, and it does not resume by itself. Reads of the chain are most of them, so the wallet sends the reads of one refresh in two requests, refreshes once a block while it is used, once a minute when it only lies open, and not at all in a hidden tab. That is about 660 an hour in use, 60 of them for the sponsor's terms, and about 60 in all for a wallet left open, which locks itself after 15 minutes. While the chain makes no blocks it is about 120 an hour. Look at **Usage** in the dashboard weekly, and daily after an announcement. If it passes half before the middle of the month, move to Pro.

**Blob operations.** Hobby includes 2,000 advanced operations (writes and listings, and opening the store's file browser in the dashboard) and 10,000 simple ones (reads that miss the cache) a month. Past either limit "you lose access to Blob and must wait 30 days" ([Vercel: Blob pricing](https://vercel.com/docs/vercel-blob/usage-and-pricing)). Onboarding, passkey recovery and notifications then stop. Payments, swaps, rotation and restoring from the 24 words go on, with [weaker limits on the sponsor](#fund-the-sponsor).

| What uses it | Advanced | Simple |
| --- | ---: | ---: |
| The day's first payment | 1 | 1 |
| Any later payment | 0 | 0, or 1 on an instance's first |
| A new wallet, or the first payment of one, which creates its account | 1 | 2 |
| Up to 20 of them that ask at once | 1, or 2 when a transaction had to be signed again | 2, or 3 then |
| The first recovery save of a passkey | 2 | 3 |
| Any later save | 1 | 2, or 3 on an instance's first |
| A passkey recovery lookup | 0 | 1, 2 on an instance's first, or 0 within half a minute of the last |
| A notification sign-up | 1 | 1 |
| Test ETH for an account | 1 | 1 |
| The push watcher, in a month | 1 for each check that finds expired subscriptions | at most 4,464, near 0 when the cache holds, and 1 for each such check |

That leaves about 1,960 writes a month. A new wallet that pays once uses two, three to five with passkey recovery and notifications, so about 390 to 980 such wallets. When many instances write one document at once, a write that lost the race is tried again and may count too.

- **Lookups have a budget.** Anyone can ask for a recovery record, and an unknown one still costs a read. Each function instance reads at most 60 a day: 30 for passkeys known to have a record, 10 for wallets that save while their account is still being set up, and 20 for all others. So strangers who guess cannot use up the reads of people with a wallet. One network gets 15 of them and one passkey 8. The known ones come from `recovery/index.json`, a list of hashed ids that an instance reads at most every two hours. That is about 2,230 reads a month for an instance that never restarts. After that lookups answer 429 until midnight UTC and saves go on. The count is in memory, so it starts over with each instance: about four instances a day, each used up, would reach the monthly limit. The firewall rule below slows such a caller down, and only Pro removes the block.
- **How to watch it:** Observability, Blob in the dashboard. Vercel also emails the owner near a limit. Look at it weekly, and daily after an announcement.
- **If it gets close:** if it is the reads, stop the push watcher. It writes only to delete expired subscriptions. Then either move the project to Pro, where more use is billed instead of blocked, or keep the limits and records in a Redis store from the Vercel Marketplace, which needs code.

**Rate limit for the open endpoints (recommended).** The API's own limits run after a request has already cost an operation. Vercel's firewall stops it earlier. Hobby allows one rate-limiting rule per project, counted by IP address over 10 seconds to 10 minutes ([Vercel: WAF rate limiting](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting)). One rule can cover both paths:

1. Open the project's **Firewall**, then **Configure**, then **New Rule**.
2. If **Request Path** equals `/api/recovery`, or (a second condition group) equals `/api/onboard`.
3. Then **Rate Limit**, fixed window, 600 seconds, 30 requests, key IP, action 429. A wallet that waits for its account asks up to 20 times in that window.
4. Save, **Review Changes**, **Publish**. Set the action to **Log** for the first day if you want to see what it would catch.

## CI

[`ci.yml`](../.github/workflows/ci.yml) runs on every pull request and on `main`, with no secrets:

| Job | What it runs |
| --- | --- |
| Types, lint and offline suites | `pnpm typecheck`, the linter and `pnpm test:offline unit` |
| Builds and browser suites | Passes when the jobs behind it have: `Build the site and the extension` once, then one `Browser: ...` job for each group of browser suites, all on that same build |
| Do not merge until this passes | `check-release.mjs --production`: the active network runs this account, its record is complete, and the deployment matches it |

The third is red on purpose until step 8 of the switch. Those three names are the ones to require on `main`. The `Browser: ...` jobs come and go with the list in `scripts/test-offline.ts`, which is also where to add a suite. To run one group: `pnpm test:offline "Browser: inspector and extension"`.

## Run the checks

Offline, with no keys:

```sh
pnpm typecheck
pnpm --filter app build
pnpm test:offline                 # everything CI runs. `unit` or `browser` runs one half.
pnpm test:hegota:client:devnet1   # the reference client. The first run downloads it.
```

Against the live devnet, without a browser:

```sh
QRYPT_REQUIRE_LIVE=1 pnpm check:api
```

`check:api` first runs the offline checks, against a stub node and a stub store. Then it runs the API handlers in-process with `SPONSOR_KEY` and `ONBOARD_KEY` loaded from `.qpay/`, and never prints them. It checks the relay allowlist, onboarding, the sponsor's refusals and limits, a payment through the gas station that lands on chain, and recovery and push authorization. Without `BLOB_READ_WRITE_TOKEN` in `.env.local`, recovery and push keep their records in memory and are checked all the same. With it, they use the real store, and its monthly allowance. `QRYPT_REQUIRE_LIVE=1` makes a skipped live half a failure.

The browser suites drive the real UI against the live devnet. Start a dev server with the keys read from their files:

```sh
SPONSOR_KEY="$(cat .qpay/hegota-sponsor.key)" ONBOARD_KEY="$(cat .qpay/hegota-onboard.key)" \
  pnpm --filter app exec vite --port 5180
```

Then, in another terminal:

```sh
npx tsx scripts/e2e-hegota.ts   # 24 words verified on create, onboard, payment, mint, self-paid ETH, Rotate key, dapp signature
pnpm test:web                   # desktop dashboard, activity, restore from the phrase in a fresh browser, Add account
pnpm test:replace-phrase        # Replace recovery phrase: atomic sweep, an unlisted token left behind, old phrase restored
pnpm test:mobile                # phone viewport, pay link paid with the fee in test USDC
pnpm test:swap                  # atomic USDC to tEUR swap, then a failing swap that rolls back
pnpm test:station               # the gas station
pnpm test:signer-fallback       # signing on the main thread when the worker does not answer
npx tsx scripts/e2e-dapp.ts     # the demo dapp through the /connect popup
pnpm test:passkey               # passkey recovery, before and after Rotate key (needs the Blob token)
pnpm test:push                  # notification subscription signed by the account key, forged one refused (needs the Blob token)
```

The extension suite needs its own build and server: see the top of `scripts/e2e-extension.ts`. Set `QRYPT_WALLET` to run the suites against another host. Each suite sends live devnet transactions and spends the sponsor's test ETH.

## Run the push watcher

The watcher reads new `Transfer` logs to subscribed accounts on the active Hegotá network, for test USDC, tEUR and ETH through EIP-7708, and sends Web Push. It reads the VAPID keys from `.qpay/push.env` and the Blob token from `.env.local`, and keeps its cursor in `.qpay/push-watcher.json`. The cursor names its chain, so after a switch it starts from the new head. It refuses to start if the RPC's chain ID or genesis does not match the record.

```sh
nohup pnpm push-watcher > .qpay/push-watcher.log 2>&1 < /dev/null & disown
```

- It reloads the subscriptions every ten minutes, so turning notifications on can take that long to start working. Restarting it reloads them at once. `QRYPT_PUSH_REFRESH_MS` changes it. On the Hobby plan do not go lower: each reload that misses the cache is one of the [10,000 reads](#vercel-limits).
- The VAPID public key must equal `VAPID_PUBLIC_KEY` in `app/src/lib/site.ts`. If you regenerate the pair, update that constant and redeploy, and every browser must subscribe again.
- After downtime it catches up at most 1,000 blocks, so it does not notify about old payments.
- It notifies 20 browsers at once, and each browser in the order of its payments. A push service that has not answered after 10 seconds is given up, and that notification is not sent again.

## Extension

- The site's build packs the extension from the same source and network and serves it at `/qrypt-extension.zip`. Nothing packed is committed, so there is nothing to rebuild by hand. `pnpm test:offline browser` checks the packed file.
- Raise `version` in `extension/static/manifest.json` with every change that installed copies cannot work with.
- `pnpm --filter app build:extension` builds `extension/dist` for development. Load it unpacked, and reload it in `chrome://extensions` after each build. `pnpm pack:extension out.zip` packs one without building the site.
- The extension calls the API on `https://www.qrypt.money`. The copy a preview offers does too. `VITE_API_BASE` changes it for a test build, which is never packed.

## Read a refusal

The wallet shows the sentence. The API also sends a `code`.

| Where | Response | Meaning |
| --- | --- | --- |
| `/api/station` | 409 `stale` | The nonce or the balance moved. The wallet rebuilds and signs again. |
| `/api/station` | 409 `richer` | Other test ETH arrived, or is about to, after the wallet priced the transaction, so part of the fee would be paid twice. The wallet prices it again. |
| `/api/station`, `/api/sponsor` | 503 `sponsor-cap` | The day's allowance is used up |
| `/api/station`, `/api/sponsor` | 429 `sponsor-account-limit` | This account has used its share of the day, or the station already covered another transaction of it that has not landed |
| `/api/station`, `/api/sponsor` | 429 `station-ip-limit` | This network has used its share of the day, or sent more than 60 requests in a minute |
| `/api/station`, `/api/sponsor` | 503 `sponsor-off` | The sentence says which: the sponsor is out of test ETH, so fund it, or `SPONSOR_MODE` does not offer this. `/api/sponsor` always answers this in `station` mode. |
| `/api/station`, `/api/sponsor` | another 4xx with a reason | The policy refused the transaction. Nothing was sent. |
| `/api/onboard` | 429 `onboard-limit` | This network address created its wallets for the day |
| `/api/onboard` | 503 `onboard-paused` | The onboarding wallet is out of test ETH, or a node refused its transaction. Look at its balance. It tries again by itself after 1 to 30 minutes |
| `/api/faucet` | 429 or 503 `faucet-limit` | The account, the network address or the day has had its test ETH, or the onboarding wallet is down to the 0.3 it keeps for new wallets. Fund it |
| All but `GET /api/sponsor` | 409 `network-moved` | The page or extension was built for another network. Clients name theirs in `x-qrypt-network` since extension 0.6.5, and one that names none counts as devnet-1 (`app/api/_network.ts`). `GET /api/sponsor` names the service's network, and the wallet then shows a notice |
| `/api/recovery`, `/api/push` | 401 | The key did not sign the request or no longer controls the account |
| any | 502 | The API could not read the chain |
| Node | `frame validation prefix exceeds gas limit` | The PROOF and VERIFY budgets total more than 100,000 gas |
| Node | `unrecognized validation prefix`, `sender must approve execution and payment together`, `paid by a paymaster` | A `pay` frame. The public mempool does not carry it. |
| Node | `claim does not hold` | The proof covers another signing hash than the node's. Compare the spec (step 1 of the switch). |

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
