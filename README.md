# Qrypt

**A post-quantum wallet for Hegotá, in developer preview.** [Open the wallet](https://www.qrypt.money/app) or [access Daisugi backups](https://www.qrypt.money/app?profile=daisugi).

Your key signs every account transaction with leanSPHINCS, a hash-based signature that Hegotá checks with a native verifier. Accounts are EIP-8141 frame-transaction accounts. Everything runs on a test network with test ETH and test tokens. Nobody has reviewed the signer, the account or the sponsor.

A new account needs no ETH. Sign-up gives it 100 test USDC, and Qrypt creates the account on the network right before its first payment. Until then its address has no code, so you can also fund it from the network's public faucet, which refuses contracts. When the account is short of test ETH for a fee, the gas station tops it up and the same transaction repays it in test USDC.

Qrypt runs on **Hegotá devnet-1** (chain 702633016). The active network is a record in [`networks.json`](packages/protocol/src/networks.json), and a production build is refused for a network that cannot run this account ([runbook](docs/runbook.md#switch-the-network)). The [architecture](docs/architecture.md) explains how it fits together, the [glossary](GLOSSARY.md) names the parts, and [docs/adr](docs/adr) records why.

## What the wallet does

| Feature | How |
| --- | --- |
| One recovery phrase | 24 words hold every key of every account. You confirm three of them before the wallet opens. |
| Send and receive | Test ETH, test USDC and tEUR. Activity is read from chain logs, including ETH through EIP-7708 transfer logs. |
| Fees in test USDC | The [gas station](#how-a-payment-works) sends the test ETH the account is short of, and the payment repays it. From an account with no ETH that is about 0.09 test USDC. |
| Fees in test ETH | An account that can cover its own fee pays it and does not use the station. |
| Swap | Uniswap v4, deployed by Qrypt. USDC, tEUR and ETH. Approvals and the swap run as one atomic batch, so a price move past your minimum undoes all of it. |
| Test assets | One click gives an account 0.01 test ETH, test USDC or tEUR. For more test ETH, paste the address into the network's public faucet before the first payment. After it the account is a contract, which that faucet refuses. |
| Rotate key | Moves the account to the next key of the same phrase. The address stays the same, and the old key stops working. |
| Replace recovery phrase | Creates a new phrase and a new account, and moves test ETH, test USDC and tEUR to it in one atomic transaction |
| Restore | From the 24 words, or from a passkey that keeps an encrypted copy of the phrase on our server. The wallet then rotates to the next key before it pays. One device at a time can use an account: the other one says so and can take it back. |
| Sign in to dapps | The wallet records the message hash onchain with `approveHash`. Dapps check it with the account's ERC-1271 `isValidSignature`. |
| Notifications and pay links | Push notifications for incoming payments, payment-request QR codes and `/pay` links, which name their network |
| Desktop, phone, extension | The same driver runs the desktop dashboard, the phone layout, the browser extension and the `/connect` popup for dapps. |

## How a payment works

A payment is one EIP-8141 frame transaction:

| Mode | Runs as | What it does |
| --- | --- | --- |
| PROOF | leanSPHINCS verifier `0x…81a3` | Your key's signature of the 40-byte signing hash |
| VERIFY | your account | Checks that your current key signed, then approves execution and payment |
| SENDER | your account | `usdc.transfer(sponsor, repay)`. Only if the station topped the account up. |
| SENDER | your account | The payment, swap or other call |

1. The browser builds the frames and signs once with leanSPHINCS.
2. If the account cannot cover the maximum fee, the wallet sends the signed transaction to `/api/station`. The station checks the layout, the proof, the nonce, the repay and your USDC balance, then sends the test ETH that is missing.
3. The same signed bytes go to the public mempool once the top-up has landed. The station sends them, and so does the wallet, through the `/api/hegota` relay. They can land only once, and closing the tab does not stop them.

The public mempool carries only transactions whose sender pays, which is why the sponsor sends ETH instead of paying inside your transaction ([ADR 0005](docs/adr/0005-the-gas-station-takes-a-signed-transaction.md)). Measured gas for every shape is in the [reference-client report](spikes/hegota-client/evidence/tx-v3-report.json), and the clients it was checked on are in the [local devnet notes](spikes/local-devnet1/README.md#clients-that-work).

## Open risks

- **The sponsor can run out for the day.** Minting is open and onboarding is free, so requests cost an attacker nothing. The sponsor stops at 0.05 test ETH a day, 0.0002 per transaction and a tenth of the day per account and per network address. When the day's total is used up, an account without test ETH has to wait for midnight UTC.
- **The sponsor is a server we run.** It cannot move funds, because only your key approves anything. If it is down, you can still pay in test ETH.
- **You repay the maximum fee.** The unused part stays in your account as test ETH. It is not refunded in USDC.
- **Permanent approvals.** A hash approved for a dapp with `approveHash` stays approved. There is no revoke, and a key rotation does not clear it.
- **The next devnet needs a new version.** EIP-8141 moved to SSZ hashes on 30 December 2026, for devnet-2. This version cannot sign for that, and a new network starts with new accounts.
- **We run on free hosting.** Vercel pauses the site if it passes a million function requests in a month. The wallet asks as little as it can ([limits](docs/runbook.md#vercel-limits)).

## Run it locally

Requirements: Node 24, pnpm, Foundry.

```sh
pnpm install
pnpm build:contracts
pnpm deploy:hegota --verify     # read-only: are the contracts of the active network there?
SPONSOR_KEY="$(cat .qpay/hegota-sponsor.key)" ONBOARD_KEY="$(cat .qpay/hegota-onboard.key)" \
  pnpm --filter app exec vite --port 5180    # the site on http://localhost:5180, with /api served by Vite
```

The dev server also reads `.env.local`. Keys live in `.qpay/`, which is never committed. They are disposable devnet keys. To run everything on your own machine, start a [local devnet-1](spikes/local-devnet1/README.md). The [runbook](docs/runbook.md) covers deploying the contracts, the [environment variables](docs/runbook.md#environment-variables), the push watcher and switching the network.

**Install the extension:** [download it](https://www.qrypt.money/qrypt-extension.zip), unzip it, open `chrome://extensions`, turn on Developer mode and choose "Load unpacked". If you have an older Qrypt extension, remove it first. The site's build packs it from the same source. From a clone: `pnpm --filter app build:extension`, then load `extension/dist`. It has its own vault, so restore your recovery phrase in it or create another wallet. It is not in the Chrome Web Store.

## Tests

```sh
pnpm typecheck
pnpm --filter app build
pnpm test:offline                 # every suite that needs no network and no keys. CI runs the same list.
pnpm test:hegota:client:devnet1   # the devnet-1 reference client runs account v3 and Qrypt's transactions
```

The live suites send real devnet transactions and need the keys. The [runbook](docs/runbook.md#run-the-checks) lists them.

## Repo map

| Path | What |
| --- | --- |
| `app/` | The site: landing page, `/app` wallet, `/connect`, `/dapp`, `/pay`, `/inspect` |
| `app/api/` | Vercel functions: `hegota` (RPC relay), `onboard`, `faucet`, `sponsor`, `station`, `recovery`, `push` |
| `app/src/lib/hegota/` | The Hegotá wallet driver, recovery phrase, keys, RPC client and signing worker |
| `packages/protocol/src/hegota-account/` | Account v3, its transactions, the sponsor policy and the API authorization. See its [README](packages/protocol/src/hegota-account/README.md). |
| `packages/lean/hegota/` | The leanSPHINCS signer |
| `extension/` | MV3 extension shell. Its pages are built from `app/src` into `extension/dist`. |
| `packages/protocol/src/networks.json` | One record per network: chain ID, genesis, RPC, explorer, faucet, the account version and transaction rules it runs, and which network is active |
| `deployments/` | Each network's contract addresses. `current.json` is a copy of the active network's file, bundled into the app and the API. |
| `scripts/set-network.ts`, `scripts/deploy-hegota.ts` | Choose the network, and deploy the test tokens and Uniswap v4 on it |
| `scripts/check-funds.mjs` | Is the network alive, and do our wallets hold test ETH? GitHub runs it once a day. |
| `spikes/hegota-client/` | Reference-client checks, with evidence in `evidence/` |
| `spikes/local-devnet1/` | Devnet-1 on one machine, and the mempool check |
| `spikes/hegota-live/` | A probe that sends every account v3 shape to a live network |
| `deployments/701563864.json`, `packages/frametx/`, `packages/falcon/`, `contracts/falcon/` | The Daisugi Falcon build, kept as an archive |

## Daisugi and Falcon archive

Daisugi retired on 14 December 2026. The sections below describe the Falcon build that ran there. Its onboarding and sponsorship endpoints are disabled.

### Falcon demo and public transaction evidence

The following sections describe the sponsored [Falcon demo](http://localhost:5180/app?profile=falcon). Its receipts cover a different account implementation.

| | |
|---|---|
| Transaction | [`0xb9b798075bb0f521d3dcf9e0acb58f3feaeb57c0b4e82f72b583f323b3b7492e`](https://explorer.daisugi.fyi/tx/0xb9b798075bb0f521d3dcf9e0acb58f3feaeb57c0b4e82f72b583f323b3b7492e) |
| Block | 175117 on Daisugi |
| Sender | a Falcon-512 account holding 0 ETH |
| Frame 0, Falcon VERIFY | 367,038 gas |
| Frame 1, sponsor VERIFY | 2,600 gas |
| Frame 2, repay gas in USDC | 32,212 gas |
| Frame 3, the payment | 24,912 gas |
| Gas fee | 0.041 test USDC |

The same send with a tampered signature is refused by the mempool ("validation prefix frame reverted").

Read the receipt yourself:

```sh
curl -s -X POST -H 'content-type: application/json' https://rpc.daisugi-devnet-0.ethpandaops.io \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionReceipt","params":["0xb9b798075bb0f521d3dcf9e0acb58f3feaeb57c0b4e82f72b583f323b3b7492e"]}'
```

### How a payment works

Every wallet transaction is one EIP-8141 frame transaction. A payment has four frames:

| # | Mode | Runs as | What it does |
|---|---|---|---|
| 0 | VERIFY, scope EXECUTION | your account | Copies the signature hash and the 1,064-byte Falcon signature, checks them with the Falcon verifier contract, approves execution |
| 1 | VERIFY, scope PAYMENT | the sponsor (a plain EOA) | The node checks the sponsor's secp256k1 co-signature and approves payment |
| 2 | SENDER | your account | `usdc.transfer(sponsor, fee)`: the gas is repaid in USDC |
| 3 | SENDER | your account | `usdc.transfer(recipient, amount)` |

1. The browser builds the frames and signs the transaction's signature hash with Falcon-512. The signature goes in an ARBITRARY signature entry, whose bytes are left out of the hash.
2. The wallet sends the signed transaction to `/api/sponsor`. The sponsor checks the frame shapes, that frame 2 repays at least its quote, that the sender runs the Qrypt account code, and that the sender holds the USDC. Only then does it add its secp256k1 signature at index 1.
3. The wallet submits the transaction to Daisugi's public mempool. The node runs both VERIFY frames before it admits it.

Any call works after frame 2: a token or ETH send, a dapp's `eth_sendTransaction`, a key rotation, a Uniswap swap. Each call is one more SENDER frame.

The fee is `ceil(maxFee * usdcPerEth / 1e18)`, where `maxFee` is the most the transaction can cost in wei. The rate is 3,000 USDC per ETH.

See [docs/architecture.md](docs/architecture.md) for the wire format, the contracts and the sponsor policy.

### Trade-offs

- **Not NIST Falcon signatures.** The lattice math is Falcon-512 (ZKNOX's NTT code), but hash-to-point uses keccak256 in counter mode instead of SHAKE256. SHAKE256 alone costs about 478k gas in the EVM, and Daisugi's mempool caps VERIFY gas at 500k. With keccak a verify costs about 297k gas. Signatures from a standard Falcon library won't verify. The wallet signs with `@noble/post-quantum`, patched to the same hash (`patches/`).
- **The gas sponsor is a server we run.** It holds an ETH float and co-signs transactions that repay it. It can't move your funds: its signature only approves payment, and only your Falcon key approves execution. But if it's down, the app can't send, and it could refuse to sign. If a repayment fails anyway, the sponsor loses that transaction's gas.
- **The sponsor charges the maximum fee.** Unused gas isn't refunded yet.
- **The verifier is experimental and unaudited** (ZKNOX ETHFALCON, `012e080`).
- **Onboarding is open.** Each new key gets a deployed account and 100 test USDC from our float, with no sybil check. That's fine for test funds.
- **Daisugi is a devnet.** It can be reset. Upstream EIP-8141 has already moved on (PROOF frames), so a later devnet will need another port.

### The wallet

| Feature | How |
|---|---|
| Send and receive | USDC, ETH and any ERC-20 you add. Receive shows your address as a QR code. Activity is read from chain logs, including ETH through EIP-7708 transfer logs |
| Gas in USDC | Every transaction is `[Falcon VERIFY, sponsor VERIFY, repay USDC, ...your calls]` |
| Browser extension | A full wallet in the toolbar: balance, assets, send, receive, activity, and a fullscreen dashboard with under the hood, connected sites and settings. The Falcon key lives in an encrypted vault: password unlock, auto-lock after 15 idle minutes, Touch ID where the browser supports WebAuthn PRF. Dapps find it through EIP-6963 and approve in the extension's own window |
| Connect without installing | An EIP-1193 provider opens the web wallet's `/connect` page in a popup. Try both ways at [/dapp](https://qrypt.money/dapp) |
| Sign in with Qrypt | `personal_sign` and `eth_signTypedData_v4` return a Falcon signature over the EIP-191 or EIP-712 hash. The account's `isValidSignature` (ERC-1271) checks it onchain |
| On your phone | Below 768 px, `/app?profile=falcon` becomes a phone wallet: a dollar balance, Receive, Send, Swap and Scan tiles, a number-pad send, payment-request QR codes and pay links (`/pay?to=…&amount=…`), scan to pay, and an "Under the hood" sheet. It installs to the home screen as a PWA |
| Face ID unlock and recovery | The web wallet's key sits in an encrypted vault, unlocked by Face ID or Touch ID (a passkey's WebAuthn PRF) or a password. With Face ID, an encrypted copy is saved to our server, so a new phone recovers the account with one prompt. The server only holds ciphertext, and only the account's own Falcon key can write it |
| Payment notifications | Turn them on in Settings and a push arrives when USDC, a token or ETH comes in, even with Qrypt closed. On iPhone this needs the home-screen app |
| Swap | Uniswap v4, which we deployed on Daisugi. USDC, tEUR and ETH, with tEUR to ETH routed through USDC. Approve, a one-block Permit2 allowance and the swap run as one atomic, Falcon-signed transaction: if the price moves past your minimum, all of it is undone |
| Back up and restore | A password-encrypted file (PBKDF2-SHA-256, 600k rounds, AES-GCM), made and read in the browser. Restore checks onchain that the key still controls the account |
| Rotate the key | A transaction signed by the current key calls `rotateKey`, which only the account itself can call. The address stays the same. The old key and old backups stop working |
| Close the account | One transaction sweeps every balance to an address you choose |

### Run it locally

Requirements: Node 24, pnpm, Foundry.

```sh
pnpm install                     # also applies the noble Falcon patch in patches/
pnpm build:contracts && (cd contracts/falcon && forge build)

pnpm setup                       # deploy verifier, key converter, MockUSDC, tEUR and a demo account; fund the sponsor and onboard keys
pnpm deploy:uniswap              # Permit2, Uniswap v4, and the USDC/tEUR and ETH/USDC pools
pnpm app                         # the site on http://localhost:5180, with /api served by Vite

pnpm send 0xRecipient 5          # CLI payment from the demo account
pnpm send 0xRecipient 5 --tamper # refused at VERIFY
pnpm swap USDC tEUR 10           # CLI swap; also: pnpm swap tEUR ETH 5, pnpm swap USDC tEUR 1 --min-out-too-high
```

All of these talk to Daisugi. `pnpm setup` and `pnpm deploy:uniswap` are idempotent: every contract is CREATE2-deployed, so a rerun skips what exists. They need a funded deployer key; see [docs/runbook.md](docs/runbook.md).

Keys live in `.qpay/`, which is never committed. They are disposable testnet keys: the deployer, the sponsor, the onboard operator and the demo account's Falcon seed.

#### Environment

| Variable | Where | What |
|---|---|---|
| `ONBOARD_KEY` | server | The EOA that deploys new accounts and mints their test USDC (`/api/onboard`) |
| `SPONSOR_KEY` | server | The gas sponsor's EOA (`/api/sponsor`). Its address must equal `sponsor` in `deployments/701563864.json` |
| `QPAY_NODE_RPC` | server and scripts, optional | Node RPC. Default `https://rpc.daisugi-devnet-0.ethpandaops.io` |
| `VITE_NODE_RPC` | browser build, optional | Node RPC for the browser. Default `https://daisugi.fyi/rpc` |
| `QPAY_DEPLOYER_KEY` | scripts, optional | Deployer key, instead of `.qpay/daisugi-deployer.key` |
| `BLOB_READ_WRITE_TOKEN` | server | Vercel Blob store for Face ID recovery and push subscriptions |

In dev, `vite.config.ts` loads `ONBOARD_KEY` and `SPONSOR_KEY` from `.qpay/daisugi-onboard.key` and `.qpay/daisugi-sponsor.key` if they aren't set, then reads `.env.local`.

The browser and the server use different RPCs on purpose. The ethpandaops endpoint returns the node's own rejection reasons but sends no CORS headers, so the browser uses `daisugi.fyi/rpc`, which allows any origin.

### Tests

```sh
pnpm build:contracts && (cd contracts/falcon && forge test)   # 6 tests: wallet signatures verify, tampering is
                                                              # rejected, verify gas, account storage, ERC-1271,
                                                              # rotateKey and setVerifier only from the account, ETH in
pnpm check:api           # onboard a fresh key through api/onboard (twice, idempotent), pay through api/sponsor,
                         # and see the sponsor refuse an underpayment
pnpm send 0xRecipient 1 --tamper
pnpm check:atomic        # ATOMIC_BATCH: a revert undoes the earlier calls, and without the flag it doesn't
pnpm swap USDC tEUR 10   # and the other pairs, plus --min-out-too-high
pnpm test:swap-encoding  # v4 price math, pool keys, router calldata
pnpm test:pay-request    # pay link, EIP-681 and address parsing
```

The Playwright suites need `pnpm app` running:

```sh
pnpm test:web        # onboard and send in /app, then a tampered signature and an underpaid fee, both refused
pnpm test:swap       # swaps in the wallet, including two hops
pnpm test:mobile     # iPhone profile: installable PWA, keypad send, pay link, scan a QR
pnpm test:passkey    # Face ID with a virtual authenticator: create, lock, unlock, send, wipe and recover, rotate
pnpm test:push       # one wallet turns on notifications, another pays it, the push watcher delivers it
pnpm test:extension  # loads extension/dist (build it first): onboard, lock and unlock, send, connect a dapp, sign in, claim tEUR
```

All of these passed on Daisugi after the port.

## History

Qrypt started at ETHGlobal Mumbai 2026 on an ethrex EIP-8141 devnet (chain 1337), with a USDC paymaster contract, a staking registry, an account factory and an ERC-8421 alt-mempool sidecar rule. It targeted the EF alt-mempool prize and Uniswap's "Build with Uniswap" prize. The hackathon demo video (3:53) is [qrypt-demo-final.mp4](https://github.com/Qrypt-Foundation/Qrypt/releases/download/demo-video/qrypt-demo-final.mp4).

That devnet is gone. The stack moved to Daisugi and then, on 15 December 2026, to Hegotá devnet-0 ([transition guide](docs/research/hegota-transition.md)). Its account v2 and that evidence belong to devnet-0 only. These are kept as history and describe the old design: `devnet/`, `sidecar/`, [docs/mempool-safety.md](docs/mempool-safety.md), [docs/submission.md](docs/submission.md), [docs/hackathon-checklist.md](docs/hackathon-checklist.md), [docs/plan.md](docs/plan.md), [docs/progress.md](docs/progress.md), [docs/demo.md](docs/demo.md), [docs/video.md](docs/video.md) and [FEEDBACK.md](FEEDBACK.md). Why each piece changed is in [docs/decisions.md](docs/decisions.md).

## Built on

Ethereum execution-specs (the Hegotá reference client), lean-sphincs (leanSPHINCS signer), Nethermind's EIP-8141 build (Daisugi), ZKNoxHQ/ETHFALCON (Falcon NTT verifier), `@noble/post-quantum` (Falcon signer, patched), Uniswap v4 (`@uniswap/v4-core`, `v4-periphery`, `universal-router` artifacts), viem, Foundry, Vite, React, shadcn/ui.

## AI usage

Built with Claude Code (Anthropic) as the coding agent, directed by the author:

- **Research and planning.** Claude Code gathered the protocol, tooling and prize research. `docs/decisions.md` records the decisions, and the author approved every major one.
- **Code.** Claude Code wrote most of the code in `contracts/`, `packages/`, `scripts/` and `app/`. The author reviewed it, ran it and decided how it should work.
- **Spikes.** Claude Code subagents ran the Falcon round-trip spike (now `contracts/falcon/` and `packages/falcon/`) and the Daisugi spike (`spikes/daisugi/`).
- **Commits.** Each commit carries a `Co-Authored-By: Claude` trailer.

## License

MIT
