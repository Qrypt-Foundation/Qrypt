# Decisions

Each entry gives the date, the decision, and why. Newest last.

## 2026-11-06

**Target the EF alt-mempool prize with a post-quantum wallet that pays gas in USDC.** The prize asks for apps that need the alt mempool. It names PQ-secure smart wallets (VERIFY above 100k gas) and ERC-20 paymasters (flexible paymaster state access). Q-Pay does both in one transaction.

**Post-quantum is non-negotiable; the USDC paymaster is the second headline.** This was your call. If something has to give, the paymaster goes first.

**Falcon-512 in a VERIFY frame, checked by a ZKNOX falcon8 verifier through our adapter.** Spike S2 measured 590k to 637k gas per verify. The other measured options were the fused core (671k to 714k) and `ZKNOX_falcon` (3.95M). All three are unaudited experimental code, pinned at ETHFALCON commit `012e080`. *Superseded 2026-12-13: the verifier now uses a keccak hash-to-point, see "Falcon-512 with a keccak hash-to-point".*

**Sign with `@noble/post-quantum`, not the kohaku WASM.** The kohaku WASM has no entropy source and replays the same randomness on every load. noble uses fresh randomness per signature. Its public key is in the coefficient domain, so we convert it once with `FalconKeyConverter.toNttKey`, a free `eth_call`. *Still true. Since 2026-12-13 noble is patched to the keccak hash-to-point.*

**The signature travels in an ARBITRARY signature entry with an empty `msg`.** On the devnet layout that entry's bytes are elided from the signature hash, so the account signs the hash and reads its own signature with `SIGDATACOPY`. VERIFY frame data is committed to the hash, so it can't carry the signature.

**Solidity reaches the frame opcodes through `@forshtat/hegota-support`.** Plain Solidity can't emit APPROVE, TXPARAM or SIGDATACOPY. HegotaSupport deploys one Yul helper per opcode in each contract's constructor, so it works on any chain running the devnet's ethrex build. Its sources are vendored in `contracts/lib/hegota-support`, because solc can't follow pnpm's symlinks. *Superseded 2026-12-13: the account is raw Yul with `verbatim` frame opcodes, and hegota-support is removed.*

**Every current alt mempool caps validation at a flat 100k, so we run our own sidecar with ERC-8421 BUDGET-010.** The workshop sidecar (hosted and stock) sums all validation-prefix execution limits against `MAX_VERIFY_GAS = 100_000`, regardless of stake (`validationPrefix.ts`). The ERC-8421 draft budgets per entity: 100k unstaked, 1M staked. The docs' landing page says a PQ signature "needs stake". We implemented BUDGET-010 in a sidecar fork: per-entity sums, a staked ceiling set by `SKANDHA_MAX_VERIFY_GAS_STAKED_ENTITY` (default 1M), and a stake check for any entity above 100k. ethrex's simulate call treats the canonical cap as informational and still traces, so no ethrex change is needed. *Superseded 2026-12-13: Qrypt moved to Daisugi, whose public mempool admits it under a 500k VERIFY budget. No sidecar.*

**The account stakes itself from its constructor.** Its first Falcon transaction already needs the staked budget, so it can't stake through one. The registry keys stake by `msg.sender`, and a constructor runs as the account, so staking there works. *Superseded 2026-12-13: there is no staking on Daisugi.*

**The paymaster price is an immutable.** Its validation then reads no storage of its own. The only foreign storage it reads is the sender's MockUSDC balance, a slot associated with the sender. *Superseded 2026-12-13: the paymaster contract is replaced by a co-signing sponsor EOA.*

**Use a local devnet (Kurtosis: ethrex plus Lighthouse).** The hosted devnet has been stalled at block `0x63ac6` since Thu 5 Nov 22:58 UTC, and its docs say it may be reset at any time. On this Mac we run it through Colima with Rosetta, because ethrex ships only an amd64 image. *Superseded 2026-12-13: Qrypt runs on the public Daisugi devnet.*

## 6 Nov: product redesign

**The product is now called Eyrie.** An eyrie is a falcon's nest, and Falcon-512 is the signature scheme. "Q-Pay" collided with existing payment brands (QPay in Qatar and Mongolia). Candidates we checked and dropped: PostQ (a post-quantum startup already uses it), Sigil (several crypto wallets), Kestrel (a Solana DeFi product), Trellis and Saker (domains and brands taken). Only the UI, README and submission text are renamed. The contracts, `@qpay/*` packages and repo keep the old name, because renaming deployed contracts would mean redeploying them for nothing.

**Two visual layers: a light wallet and a dark "under the hood" inspector.** Users see a calm wallet. Judges see frames, gas and mempool verdicts. The inspector is open by default because that's what the EF prize is judged on. It reuses shadcn's `.dark` tokens by putting `className="dark"` on the panel, so there's one component set.

**Libraries: shadcn/ui on Base UI plus Motion, nothing else.** No Radix (the project already uses Base UI primitives), no Magic UI or Aceternity (decorative effects read as generic), no router (two routes, and `/app` is lazy-loaded so the landing page ships no viem or Falcon code).

**`lib/qpay.ts` only gained additive changes** (an onboarding progress callback and `estimateFee`), so the send path the judges use didn't change.

## 6 Nov (night): a full wallet

**Transactions are a list of calls.** `buildWalletTx` emits `[Falcon VERIFY, paymaster VERIFY, repay USDC, ...calls]`. The paymaster only inspects the frame after it, so any asset send, dapp call, key rotation or sweep needs no new contract. This replaced the fixed four-frame payment, which was a special case. *Still the shape since 2026-12-13, with the sponsor's VERIFY in place of the paymaster's.*

**Account v2, not a new contract family.** `receive()`, `rotateKey` and ERC-1271 were added to `QPayAccount`, and only the factory layer was redeployed (`pnpm deploy:account`): the verifier, USDC, paymaster and registry are unchanged. One trap: Solidity sends every empty-calldata call to `receive()`, including the zero-value VERIFY frame. So `receive()` runs the VERIFY logic when `msg.value == 0`, and accepts ETH otherwise. *Superseded 2026-12-13: the account is `QryptAccount.yul`, CREATE2-deployed without a factory.*

**Closing an account needs no contract code.** The account calls the registry's `unlockStake` and `withdrawStake` from SENDER frames; with an unstake delay of 0, both fit in one transaction, followed by the sweeps. *Superseded 2026-12-13: with no stake, closing is just the sweeps.*

**The fee bound is deliberately generous.** A frame carrying ETH and no calldata came out 2.9k gas over our `max_cost` model, and the paymaster rejected it with `FeeTooLow`. The bound now adds 9k gas per value frame and 2% overall, which is about 0.0003 USDC per transaction. Underpaying makes a transaction fail; overpaying by a fraction of a cent doesn't. *Superseded 2026-12-13: the fee is quoted on the transaction's `maxFee`, which already bounds every frame and intrinsic gas.*

**Dapp connect has one approval page and two ways in.** The `/connect` page on the wallet's origin is the only code that touches the Falcon key. The popup provider reaches it with `window.open` and `postMessage`. The extension is a key-less relay that opens the same page and gets the answer back through `externally_connectable`. We rejected a self-contained extension wallet with its own key store: it would mean two accounts, two approval UIs, and a key in extension storage. In both flavours the requesting origin comes from the browser, never from the dapp.

**Sign-in uses ERC-1271, not ECDSA recovery.** A Falcon signature can't be `ecrecover`ed, so dapps call the account's `isValidSignature`. It costs about 0.7M gas, but it's free in an `eth_call`.

**Activity comes from chain logs.** `Transfer` events in and out, plus the devnet's EIP-7708 ETH transfer logs from `0xff…fe`, so the history follows the account to any device. Local storage keeps only attempts that never reached the chain. *Still true. Since 2026-12-13 scans run in 10k-block windows from `startBlock` with a local cache.*

**Key backup is a password-encrypted file, made in the browser.** It uses PBKDF2-SHA-256 at 600k rounds and AES-GCM, through WebCrypto with no dependency. Restoring compares the decrypted key with the account's onchain `falconPubkey`, so a backup that was rotated away is refused rather than silently installed.

**Extension testing is automated.** `pnpm test:extension` loads the unpacked extension in Playwright's Chromium and runs discover, connect, sign-in and claim against the live devnet.

## 7 Nov: the extension becomes the wallet

**The key moves into the extension.** The first extension was a key-less relay to the website's `/connect`, which made "Open wallet" just open a website. A Talisman-style wallet needs the key where the UI is: popup, fullscreen dashboard and approval window all inside the extension. The website keeps its own key for people without the extension; a backup file moves an account between them. This reverses the 6 Nov "one account, two ways in" decision, on purpose.

**Envelope encryption with a session key.** A random data key encrypts the seed; the password (PBKDF2, 600k) and optionally Touch ID (WebAuthn PRF + HKDF) each wrap that data key. The unlocked data key lives in `chrome.storage.session`, which survives the service worker being killed but not a browser restart. Auto-lock is 15 idle minutes.

**Touch ID only where it's real.** Chrome's own profile passkeys don't support PRF; iCloud Keychain passkeys do (Chrome 132+). We create the passkey, check whether PRF came back, and only then wrap the key. Otherwise we say so and keep the password.

**One codebase, two builds.** Signing goes through a `KeyStore` interface and all wallet state lives in `useWallet()`, so the website, popup and dashboard share every feature. The extension pages are a second Vite build of the same `src`.

**Approvals inside the extension.** The background worker opens `approve.html`, which unlocks first if needed and reuses the website's review/execute code. `externally_connectable` is gone: nothing outside the extension can talk to it except through the page provider.

## 7 Nov: renamed to Qrypt, on qrypt.money

The product is now **Qrypt**, at `qrypt.money`. Known conflict, accepted: **Qrypt Inc.** (New York, 2017) sells quantum-resistant encryption and owns qrypt.com, the same category as us. That's a trademark and search risk for a real product; it was accepted for now. Storage keys (`eyrie.vault`, `qpay.*`) and the backup format id stay unchanged, so existing wallets and backup files keep working. The mark is a "Q" drawn with lattice points.

**Mobile direction: an installable web wallet first, not a native app.** The Secure Enclave can't sign Falcon, so a native app only wraps the key in hardware. Most of that protection is available on the web through passkey PRF (Face ID), and judges can use it today without TestFlight. A Capacitor iOS shell stays on the roadmap for App Store distribution, native push and Secure Enclave wrapped keys.

## 7 Nov: phone wallet, Face ID recovery, push

**Recovery records live on our server, written only by the account.** You chose a private Vercel Blob store over an onchain registry. Writes are authenticated by the account's own Falcon key through ERC-1271, so there are no passwords, no ECDSA and no admin, and nobody can overwrite someone else's record. The store only holds ciphertext. Moving to an onchain registry later is a contained change.

**Passkeys can't weaken post-quantum security here.** WebAuthn PRF is the authenticator's symmetric `hmac-secret`, not its P-256 signature. A quantum attack on P-256 doesn't reveal it, and the account's authority stays Falcon-512.

**The phone UI is the same `/app`, not a separate app.** Below 768 px the route renders a phone layout on the same `useWallet()` hook, so every feature and fix lands on both.

**The service worker has no fetch handler.** Offline caching would mean users could run a stale wallet; a wallet should always run the deployed code. The worker only shows notifications.

**The push watcher runs on the laptop, next to the sidecar.** It needs a long-running process and the VAPID private key, which we keep off Vercel. The VAPID public key is committed in `lib/site.ts`. Because the watcher POSTs to whatever endpoint a record holds, `/api/push` and the watcher only accept known push-service hosts.

**The web wallet uses the extension's dashboard.** The desktop `/app` was a light wallet column with a dark inspector always open, built for the Eyrie demo. It looked like neither the extension nor the phone. Now one dark dashboard serves the website and the extension. The inspector is a section, and a pin keeps it beside the wallet for demos, so the "watch the frames while you send" view survives without taking half the screen by default.

## 7 Nov: Uniswap v4 swaps

**Deploy Uniswap v4 ourselves, from the npm artifacts.** The devnet has no DEX, and the Trading API only serves mainnet chains. The official packages ship bytecode, so nothing is recompiled. We use Universal Router 2.1.0 and encode its exact struct layouts (`ExactInputParams` has `minHopPriceX36`; single-hop doesn't), checked against the deployed router. *On Daisugi, Permit2 is also ours: see "Permit2 replayed at its canonical address".*

**Swaps are one atomic batch.** EIP-8141's ATOMIC_BATCH flag (proven on the devnet with `pnpm check:atomic`) means approve plus swap can't half-happen. The Permit2 allowance expires in the same block, so nothing usable is left behind. *Still true on Daisugi.*

**World ID was tried and removed.** We built a World ID Proof of Human gate on sponsored onboarding (one free account per human), and it worked end to end with the Simulator. But it added a World App step before anyone could even see the wallet, and most people don't have an Orb-verified World ID. For a devnet wallet, a smooth first minute matters more than sybil protection on test funds, so onboarding is open again. If the float ever needs protecting, a rate limit or a small paid path is lighter than an identity check.

## 13 Dec 2026: the move to Daisugi

The full trail, with evidence for each step, is in `.audit/daisugi-port.tsv`. The spike that proved it is `spikes/daisugi/RESULTS.md`.

**Move to Daisugi.** The ethrex devnet Qrypt was built on is dead. Daisugi is a live public EIP-8141 devnet on Nethermind (chain id 701563864). A spike showed a Falcon-512 signed frame transaction admitted by its public mempool and included on chain, and a tampered one refused. Its mempool takes a VERIFY prefix up to 500k gas (declared limits plus signature costs), so no alt mempool, sidecar or staking is needed. This supersedes the sidecar, BUDGET-010, staking and local-devnet decisions above. Daisugi's wire format differs from ethrex's: it needs a `nonceKeys` list, `maxFee` is a total in wei, and state gas reads 0, so code deposit is paid from execution gas. Upstream EIP-8141 has already moved on to PROOF frames, so a later devnet will need another port.

**Falcon-512 with a keccak hash-to-point.** The NIST verifier costs 590k to 640k gas, over Daisugi's 500k cap. Profiling showed SHAKE256 hash-to-point plus the s1 norm was 478k of that. We replaced SHAKE256 with keccak256 in counter mode, the same stream as ZKNOX `hashToPointEVM`, and kept ZKNOX's `falcon_core8` NTT for the lattice check. A verify now costs about 297k gas in forge, and the whole VERIFY frame used 367,038 onchain. The signer is `@noble/post-quantum` with `HashToPoint` patched to match (`patches/`). The cost: these signatures are not NIST FN-DSA, and a standard Falcon library can't produce or check them.

**A co-signing sponsor EOA instead of a paymaster contract.** Nethermind caps every code paymaster at one pending transaction and bans SLOAD outside `tx.sender` during validation (`FrameTxPaymasterFilter.cs`, `FrameTxValidationTracer.cs`). A USDC paymaster contract has to read the sender's USDC balance, and one pending transaction for the whole app doesn't work. An EOA payer runs default code and has neither limit. So the payer is a plain EOA, and `/api/sponsor` decides off-chain whether to co-sign: right frame shapes, a repay frame that covers the quote for `maxFee`, a sender running the Qrypt account code, and a sender holding the USDC (`checkSponsorable`). The API takes the raw `0x06` transaction, so there is no JSON schema to keep in sync, and the wallet submits the transaction itself. The trade-off is real: the old paymaster was permissionless code, and the sponsor is a server we run. It can't move funds, because it only approves payment. But it is a liveness dependency (if it's down, the app can't send), it could refuse to sign, and it loses a transaction's gas if a repayment it approved fails.

**Raw Yul account, CREATE2 without a factory.** Solidity can't emit Daisugi's frame opcodes, and delegatecalls to helper contracts risk the EIP-8298 validation rules. So `QryptAccount.yul` uses `verbatim`, keeps the Falcon key in its own storage (so `rotateKey` still works), and approves whatever scope the frame's flags allow. Accounts are CREATE2-deployed through the deterministic deployer `0x4e59…956C` with salt `keccak256(nttKey)`. That drops the factory, and the browser knows its address before the account exists. `/api/onboard` deploys it and mints 100 test USDC, and is idempotent. One bug from this port is worth remembering: Yul evaluates call arguments right to left, so the verifier's result was first read before the staticcall ran, and the account would have approved any signature. It was found and fixed during the port: `cast disassemble` now shows the result read after the STATICCALL.

**Permit2 replayed at its canonical address.** Daisugi has no Permit2. Instead of deploying our own copy at a new address, `scripts/deploy-uniswap.ts` replays Permit2's mainnet CREATE2 input (`salt || initcode`) through the same deterministic deployer, so it lands at `0x000000000022D473030F116dDEE9F6B43aC78BA3` and the app's Permit2 constant stays valid. The v4 contracts are CREATE2-deployed from the npm artifacts by frame transactions. The ETH/USDC pool is seeded with 3 ETH instead of 10, to fit the deployer's balance.

**Browser and server use different RPCs.** The ethpandaops RPC returns the node's own rejection reasons, which the scripts and the API want. But it sends no CORS headers (a preflight gets 204 without `Access-Control-Allow-Origin`), so browsers can't use it. `daisugi.fyi/rpc` allows any origin and admits frame transactions once `nonceKeys` is set. So the browser uses `daisugi.fyi/rpc` (`VITE_NODE_RPC`), and the server and scripts use ethpandaops (`QPAY_NODE_RPC`). The node also caps `eth_getLogs` at 10,000 blocks, so the app scans activity in windows from the deployment's `startBlock` and caches it in `localStorage`.
