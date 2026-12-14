# Qrypt

**An experimental Ethereum wallet for EIP-8141 on Daisugi.**

The default wallet signs with leanSPHINCS and activates on its first test ETH or token payment. [Phase 2](docs/research/phase-2.md) adds USDC and tEUR, optional USDC fees after activation, swaps, dapp approvals, an extension wallet and passkey recovery. The Falcon demo remains available. See [Ethereum upgrade compatibility](docs/research/ethereum-upgrades.md) for the Daisugi and Hegotá differences.

It runs on [Daisugi](https://daisugi.fyi), a public EIP-8141 devnet run on Nethermind (chain id 701563864). Everything is test money. Nothing here touches mainnet, and the contracts are not audited.

Qrypt was called Q-Pay, then Eyrie, while we built it, so the `@qpay/*` packages and some storage keys keep the first name.

## Experimental leanSPHINCS wallet

Open [Qrypt](https://www.qrypt.money/app) for the Daisugi wallet. Desktop has a sidebar and a pinnable **Under the hood** panel. On mobile, open **Settings** for backup, key rotation and account details. **Activity** includes token transfers and receipts. The [Falcon demo](https://www.qrypt.money/app?profile=falcon) keeps its own account and vault. Switching views never converts a signing key.

Run `pnpm app` and open [the local wallet](http://localhost:5180/app). Create a Daisugi account, verify an encrypted backup and fund it from the public faucet before the first payment. This profile pays fees in test ETH. Run `pnpm test:lean` for the isolated browser test. Run `pnpm test:lean:receipts` to independently verify [public Daisugi payments and swaps](docs/research/phase-2-live.md) without a wallet. See [integration notes and limitations](docs/research/wallet-integration.md) for the evidence and remaining live checks.

Open [the frame inspector](http://localhost:5180/inspect) to compare public Daisugi receipts, decode Hegotá proof frames and replay a same-address leanSPHINCS to Falcon-512 switch with test keys. See [the Phase 3 guide](docs/research/phase-3.md) for commands and limitations. The switch is an offline demo for a new account template. Existing wallets retain their signing scheme.

Run `pnpm test:lean:execution` to verify [approval rollback](docs/research/atomic-rollback.md) and [USDC sponsorship](docs/research/lean-sponsorship.md) using public Daisugi history. Run `pnpm test:profiles` for [offline Hegotá compatibility](docs/research/hegota-envelope.md).

## Falcon demo and public transaction evidence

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

## How a payment works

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

## Trade-offs

- **Not NIST Falcon signatures.** The lattice math is Falcon-512 (ZKNOX's NTT code), but hash-to-point uses keccak256 in counter mode instead of SHAKE256. SHAKE256 alone costs about 478k gas in the EVM, and Daisugi's mempool caps VERIFY gas at 500k. With keccak a verify costs about 297k gas. Signatures from a standard Falcon library won't verify. The wallet signs with `@noble/post-quantum`, patched to the same hash (`patches/`).
- **The gas sponsor is a server we run.** It holds an ETH float and co-signs transactions that repay it. It can't move your funds: its signature only approves payment, and only your Falcon key approves execution. But if it's down, the app can't send, and it could refuse to sign. If a repayment fails anyway, the sponsor loses that transaction's gas.
- **The sponsor charges the maximum fee.** Unused gas isn't refunded yet.
- **The verifier is experimental and unaudited** (ZKNOX ETHFALCON, `012e080`).
- **Onboarding is open.** Each new key gets a deployed account and 100 test USDC from our float, with no sybil check. That's fine for test funds.
- **Daisugi is a devnet.** It can be reset. Upstream EIP-8141 has already moved on (PROOF frames), so a later devnet will need another port.

## The wallet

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

**Install the extension:** download [qrypt-extension.zip](https://qrypt.money/qrypt-extension.zip), unzip it, open `chrome://extensions`, turn on Developer mode and choose "Load unpacked". From a clone: `pnpm --filter app build:extension`, then load `extension/dist`. Select **Open leanSPHINCS wallet** to create a wallet or restore an encrypted backup in a tab. The toolbar opens the leanSPHINCS wallet by default. The website and extension store separate vaults. Use one signing device at a time. The Falcon demo and optional sponsorship need the hosted API. This build is distributed as a ZIP outside the Chrome Web Store.

## Run it locally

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

### Environment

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

## Tests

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

## Repo map

| Path | What |
|---|---|
| `app/` | The site: landing page, `/app` wallet, `/connect`, `/dapp`, `/pay` |
| `app/api/` | Vercel functions: `onboard`, `sponsor`, `recovery`, `push` |
| `extension/` | MV3 extension shell. Its pages are built from `app/src` into `extension/dist` |
| `packages/frametx/` | Frame transaction encoding, the wallet transaction builder, the sponsor policy, EOA transactions, CREATE2 accounts |
| `packages/falcon/` | Falcon-512 signer on `@noble/post-quantum` |
| `contracts/src/` | `QryptAccount.yul`, `MockUSDC`, `MockToken` (tEUR) |
| `contracts/falcon/` | `QryptFalconVerifier`, `FalconKeyConverter`, forge tests |
| `patches/` | The keccak hash-to-point patch for `@noble/post-quantum` |
| `scripts/` | Deploy, CLI send and swap, API and atomic-batch checks, Playwright suites, push watcher |
| `deployments/701563864.json` | Live Daisugi addresses, bundled into the app and the API |
| `spikes/daisugi/` | The throwaway spike that proved Falcon fits Daisugi's mempool |
| `.audit/daisugi-port.tsv` | Decision trail of the Daisugi port, with evidence |

## History

Qrypt started at ETHGlobal Mumbai 2026 on an ethrex EIP-8141 devnet (chain 1337), with a USDC paymaster contract, a staking registry, an account factory and an ERC-8421 alt-mempool sidecar rule. It targeted the EF alt-mempool prize and Uniswap's "Build with Uniswap" prize. The hackathon demo video (3:53) is [qrypt-demo-final.mp4](https://github.com/yashj09/Qrypt/releases/download/demo-video/qrypt-demo-final.mp4).

That devnet is gone, and the stack now runs on Daisugi. These are kept as history and describe the old design: `devnet/`, `sidecar/`, [docs/mempool-safety.md](docs/mempool-safety.md), [docs/submission.md](docs/submission.md), [docs/hackathon-checklist.md](docs/hackathon-checklist.md), [docs/plan.md](docs/plan.md), [docs/progress.md](docs/progress.md), [docs/demo.md](docs/demo.md), [docs/video.md](docs/video.md) and [FEEDBACK.md](FEEDBACK.md). Why each piece changed is in [docs/decisions.md](docs/decisions.md).

## Built on

Nethermind's EIP-8141 build (Daisugi), ZKNoxHQ/ETHFALCON (Falcon NTT verifier), `@noble/post-quantum` (Falcon signer, patched), Uniswap v4 (`@uniswap/v4-core`, `v4-periphery`, `universal-router` artifacts), viem, Foundry, Vite, React, shadcn/ui.

## AI usage

Built with Claude Code (Anthropic) as the coding agent, directed by the author:

- **Research and planning.** Claude Code gathered the protocol, tooling and prize research. `docs/decisions.md` records the decisions, and the author approved every major one.
- **Code.** Claude Code wrote most of the code in `contracts/`, `packages/`, `scripts/` and `app/`. The author reviewed it, ran it and decided how it should work.
- **Spikes.** Claude Code subagents ran the Falcon round-trip spike (now `contracts/falcon/` and `packages/falcon/`) and the Daisugi spike (`spikes/daisugi/`).
- **Commits.** Each commit carries a `Co-Authored-By: Claude` trailer.

## License

MIT
