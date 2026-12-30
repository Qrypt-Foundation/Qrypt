# 28 · What the December PQ calls mean for Qrypt

[Research index](README.md) · 16 December 2026, [updated 19 December](#19-december-update) · Calls up to 17 December, repositories checked 19 December · Test assets on devnets only

Hegotá devnet-1 will very likely break every Qrypt signing path. The 160-bit leanSPHINCS parameters are merged upstream. Open EIP-8141 pull requests would also change HASCLAIM, the account key, the signing hash and possibly the whole encoding. Devnet-1 starts from a new genesis, so this is a fresh deployment, not a user migration. Devnet-0 accounts and test assets stay behind. At the wallet call, Ethlabs and the EF said a canonical PQ account and an account interoperability standard are coming around January, and Ansgar Dietrichs asked wallets to wait for them before shipping. Our 280-byte account v2 is the kind of bespoke account he warned about, so it should stay a devnet research vehicle. The decision this week is whether to build the devnet-1 port now or only prepare it. We recommend preparing now and building only after ACDE #251 (17 December) and a devnet-1 test release pin the spec.

## 31 December update

The public devnet-1 has run since 29 December 2026 as chain 702633016, and Qrypt runs on it. It pins EIP-8141 at `19ca3abf` and `tests-hegota-devnet@v1.0.0`. Where the sections below differ from this, this holds.

- **Devnet-1 as launched.** RLP and SHAKE256 hashes, base cost 12,000, 48 gas for a proof byte, and a public mempool for senders who pay for themselves. No end date is announced. An ACDT agenda calls it "likely short-lived".
- **SSZ is decided.** ACDE accepted it for both hashes on 29 December, and it was merged into [EIP-8141 on 30 December](https://github.com/ethereum/EIPs/blob/b02c5f5f/EIPS/eip-8141.md). Every frame must then name its target. Devnet-2 is loosely aimed at 14 January, and Qrypt needs new transaction code for it. The [runbook](../runbook.md#1-compare-the-released-spec-the-clients-and-the-code) lists the changes.
- **ERC-1271 in the default account** looks likely and is not merged. The next discussion is on 5 January. Until then account v3 stays ([ADR 0003](../adr/0003-custom-account-v3-until-default-account-has-erc-1271.md)).
- **The spec freeze** moved to 16 to 18 January 2027.
- **Besu** leaves the frame results out of receipts. Qrypt asks again when that happens ([draft report](outreach/besu-frame-receipts.md)).

## 19 December update

Checked 19 December 2026, about 09:00 to 11:00 UTC. EIP-8141 master was at [`d2bd6d42`][eip8141m]. Call times are transcript times. For ACDE #251 the video is 3m24s behind the transcript, and each citation links the video at that second. The sections after this one keep their 16 December text. Where a table row no longer holds, its last cell says "Superseded 19 Dec".

### What changed

- ACDE #251 scheduled EIP-7851 and EIP-8151 for Hegotá. It declined EIP-8250.
- EIP-8141 master already breaks account v2. Our VERIFY code calls `TXPARAM(0x08)`, which now halts. The memory-slice HASCLAIM, the raw public key as the claim key and a SHAKE256 signing hash are all merged.
- Devnet-1 is cut on 21 December and launches 21 to 23 December. It runs 160-bit leanSPHINCS with a 40-byte signing hash over RLP. SSZ waits for the next ACDE.
- Devnet-1 plans a minimal mempool with paymasters out. Our zero-ETH sponsored shape may not enter the public pool. The sponsorship risk moves from SPECULATION to PLANNED.
- lean-sphincs #117 merged. Qrypt adopts its 24-word phrase as the root of every key.
- Qrypt will switch hard to devnet-1 as a developer preview, with a custom account v3. See [Qrypt's decisions](#qrypts-decisions).

### ACDE #251, 17 December

Sources are [Forkcast][acde251], the [video][acde251v] and [pm#2336](https://github.com/ethereum/pm/issues/2336). The Hegotá items came from the in-person Eisblume interop that week. lightclient posted its decision log in chat at 00:26:45. We could not load that log.

| Time | Who | What was said or decided | Status |
|---|---|---|---|
| 00:27:09 ([video](https://youtu.be/5zvvIdZe5fw?t=1425)) | lightclient | "Hegota devnet 1, we'll try to have on December 21st" | PLANNED |
| 00:27:48 ([video](https://youtu.be/5zvvIdZe5fw?t=1464)) | lightclient | "we have kind of agreed that going with this, like, default account … as something a little bit more than just an account that you migrate from your ECDSA to a PQ account, is something that's good." | PLANNED |
| 00:28:57 ([video](https://youtu.be/5zvvIdZe5fw?t=1533)) | lightclient | On the keystore, "It's still a question whether the default account would use the keystore". The devnet-1 page defers the keystore to devnet-2. | PROPOSED |
| 00:29:35 ([video](https://youtu.be/5zvvIdZe5fw?t=1571)) | lightclient | Signature floor of "either 48 gas or 50 gas per byte", so a leanSPHINCS transaction costs "closer to, like, 300,000" instead of about 450,000 | PLANNED ([#12973][e12973]) |
| 00:30:07 ([video](https://youtu.be/5zvvIdZe5fw?t=1603)) | lightclient | "we will make the signature hash of the transaction also be 40 bytes, so that has pretty big downstream effects for anyone who, like, constructs signature hashes to sign." | CONFIRMED in master |
| 00:30:35 ([video](https://youtu.be/5zvvIdZe5fw?t=1631)) | lightclient | "for devnet 1, what we'll do is we'll just go with this, like, SHAKE256-320, 40-byte hash over the RLP." SSZ or RLP is reconsidered at the next ACDE. | CONFIRMED for devnet-1 |
| 00:31:01 ([video](https://youtu.be/5zvvIdZe5fw?t=1657)) | lightclient | "we think we want to support the ERC 1271 signature in the default account. That feels like a pretty critical, feature to support, even in a minimal default account." | PLANNED. [#12975][e12975] leaves it out. |
| 00:31:18 ([video](https://youtu.be/5zvvIdZe5fw?t=1674)), 00:34:17 | lightclient | The signing hash becomes the user-facing transaction identifier. "the, like, RPC hash is going to be, like, the 32-byte, you know, prefix on that". | PLANNED ([#12974][e12974]) |
| Chat 00:32:37 to 00:33:21; audio 00:33:05 ([video](https://youtu.be/5zvvIdZe5fw?t=1781)) | frangio, lightclient, Ben Adams | frangio asked "are there reasons not to do 1271?" lightclient replied "Less is more". Ben Adams said aloud "I believe that's included." | Unresolved |
| 00:37:57 ([video](https://youtu.be/5zvvIdZe5fw?t=2073)) | Stefan Starflinger | "we would be looking at adding this 160-bit cryptography to Hegota devnet 1, from the 144-bit." | PLANNED |
| 00:42:15 ([video](https://youtu.be/5zvvIdZe5fw?t=2331)) | Ansgar Dietrichs | EIP-7851 moved to SFI | CONFIRMED |
| 00:42:39 ([video](https://youtu.be/5zvvIdZe5fw?t=2355)) | Ansgar Dietrichs | EIP-8151 moved to SFI | CONFIRMED |
| 01:39:21 ([video](https://youtu.be/5zvvIdZe5fw?t=5757)) | Ansgar Dietrichs | EIP-8250 declined in the DFI batch | CONFIRMED |
| 01:39:39 ([video](https://youtu.be/5zvvIdZe5fw?t=5775)) | Ansgar Dietrichs | SLH-DSA, P-384, P-521 and ML-DSA-44 verifiers moved to PFI, default out | CONFIRMED |
| 01:40:40 ([video](https://youtu.be/5zvvIdZe5fw?t=5836)) | Ansgar Dietrichs | "ACDE in two weeks will be on Tuesday instead of Thursday." That is 29 December. [pm#2353](https://github.com/ethereum/pm/issues/2353) still says 31 December. | CONFIRMED |
| 01:40:54 ([video](https://youtu.be/5zvvIdZe5fw?t=5850)) | Ansgar Dietrichs | "we are trying to track towards having a Hegota spec freeze" by that ACDE. "Obviously, this cannot be guaranteed". | PLANNED |
| 01:48:03 ([video](https://youtu.be/5zvvIdZe5fw?t=6279)) | Ansgar Dietrichs | "if you are a wallet or otherwise directly involved with the kind of account flow, this obviously will change a lot". "If you are not yet in touch, do reach out." | Guidance |

The call did not discuss the mempool or sponsorship beyond the keystore.

### EIP-8141 master since our pin

Our pin is `2a8d5a46` (11 December). Master moved to `d2bd6d42` (18 December, 14:23 UTC). Nothing touched the file after that.

| Commit | PR | Merged (UTC) | Change | Effect on Qrypt |
|---|---|---|---|---|
| [`17e50434`][c17e5] | [#12931][e12931] | 17 Dec 05:11 | Claim data becomes `k ‖ m ‖ key ‖ msg ‖ proof`. HASCLAIM takes `(verifier, offset, length)` over memory. The leanSPHINCS claim key is the raw 36-byte public key. It carries the content of #12930. | Account runtime rewrite. A raw key changes every CREATE2 address. |
| [`c1574728`][cc157] | [#12946][e12946] | 17 Dec 18:47 | `SELFDESTRUCT` reverts inside frame transactions | None |
| [`c97a3d15`][cc97a] | [#12954][e12954] | 17 Dec 18:56 | Signing hash is `shake256(0x06 ‖ rlp(elided), 40)`. The 32-byte hash is its first 32 bytes, not Keccak. | Signer changes. The sponsor signs the SHAKE256 prefix. |
| [`870c91f2`][c870c] | [#12947][e12947] | 17 Dec 19:39 | EIP-7851 allows `SETSELFDELEGATE` in initcode | A CREATE2 account can store its key at birth and then delegate to the default code |
| [`e20631d9`][ce206] | [#12958][e12958] | 17 Dec 19:51 | `TXPARAM` no longer returns the signing hash. "Undefined `param` values result in an exceptional halt." VERIFY code writes a zero `msg` and HASCLAIM substitutes the hash. | Every v2 transaction is invalid on master (`v2.ts:100`) |
| [`d108f5a9`][cd108] | [#12971][e12971] | 17 Dec 21:04 | EIP-7851 mempool exception covers the ERC-7562 deployment frame | None today |
| [`cd68a8f7`][ccd68] | [#12966][e12966] | 18 Dec 14:16 | `FRAME_TX_INTRINSIC_COST` goes from 12,000 to 9,000 | Fees and the USDC repay change |
| [`d2bd6d42`][cd2bd] | [#12617][e12617] | 18 Dec 14:23 | Frame data cost, proofs included, no longer counts against `MAX_VERIFY_GAS`, which stays 100,000 | Our prefixes still fit |

[#12930][e12930] closed unmerged on 17 December. lightclient wrote "This landed as part of #12931 (master has the `k`/`m` length bytes and the memory-slice `HASCLAIM` now), so I think it can be closed."

Still open on 19 December, all listed as devnet-1 blockers:

- [#12932][e12932] (head `4cebdca7`). 0x81a3 takes a 40-byte key, a 40-byte message and a 6,772-byte signature at lean-sphincs `27c690a4`. Gas 23,500, and "With warm access the frame needs at least 23,600 execution gas". lightclient asked for a rebase and new vectors and wrote "Happy to approve after that." soispoke replied "should be good now".
- [#12972][e12972]. Keeps data costs out of `MAX_VERIFY_GAS`. Master already has this through #12617.
- [#12973][e12973]. A 48 gas per byte floor for proof bytes of the two protocol verifiers, "temporary … until EIP-8288".
- [#12974][e12974]. "the user-facing tx hash becomes the 32-byte signature hash". It removes the witness-hash construction.
- [#12975][e12975] (head `441aaaba`). The protocol default account. See below.

### Devnet-1 scope, blockers and dates

The [devnet-1 page][dn1final] says "Target: week of Monday 2026-12-21 (`devnet-1` cut Dec 21, launch Dec 21 to 23)".

- **Scope.** EIP-8141 at master `d2bd6d42` plus the five PRs above. EIP-7851 at `d108f5a9`. EIP-8151 at `a6ff8bb4`. EIP-8565 `VOUCH`, which ACDT #108 is asked to confirm. EIP-8163. "minimal mempool v1 (`PROOF`/`VERIFY` shapes only, paymasters out, expiry kept)".
- **Crypto.** [leanVM bindings-v0.25.0][leanvm025]. A 40-byte leanSPHINCS key and message, a 6,772-byte signature. The page says devnet-1 is "breaking compatibility with `devnet-0`, all keys and genesis regenerate".
- **Deferred to devnet-2.** SSZ, decided at the 29 December ACDE. The keccak-f opcode. The EL keystore. Final gas calibration and the full mempool tests.
- **Blockers.** Merge #12932, #12972, #12973, #12974, #12975 and #12983 on EIP-8151. Tag `tests-hegota-devnet@v1.0.0` ([EELS #4191](https://github.com/ethereum/execution-specs/issues/4191)). On 19 December none of the five EIP-8141 PRs had merged, execution-specs had no devnet-1 branch and the latest test release was still v0.1.0.
- **Clients.** reth, Besu and nimbus-eth1 have `hegota-devnet-1` branches. geth, Nethermind, Erigon and ethrex had none.
- **Devnet-0.** Still up at block 35,746 at 10:57 UTC on 19 December. We found no retirement date.
- **Dates.** ACDT #108 on 21 December. ACDC #194 on 22 December. ACDE #252 and the spec-freeze target on 29 December.

### The protocol default account (#12975)

[#12975][e12975] is PROPOSED. A keyed account delegates to `DEFAULT_ACCOUNT = address(0x8141)`, a provisional address. It stores `verifier ‖ k ‖ key` in its own storage, two slots for a 40-byte key. A frame proves the key with a proof under the stored verifier.

- **It has** rotation through a set-key operation that proves the current and the new key, batching, and sponsorship. In the PR text, "a `pay` frame whose target executes the default code (a default-code sponsor) is not a paymaster". An account can later move to a wallet with the set-delegate operation. The devnet-1 page says "no un-delegation".
- **It lacks ERC-1271.** The author wrote "I left ERC-1271 and the receiver hooks out for now since those are still tentative." The spec text says "The default code answers frames only." A contract that asks such an account to validate a signature through ERC-1271 "gets no reply", and a safe transfer of an ERC-721 or ERC-1155 token to it reverts.
- **A key with no ECDSA history** reaches the default account through CREATE2 initcode that stores the key and then runs `SETSELFDELEGATE`.

Qrypt signs for dapps through ERC-1271. An `approveHash` transaction records a hash that `isValidSignature` then accepts. Without ERC-1271 the default account cannot sign for dapps. This is why we keep a custom account for now ([ADR 0003](../adr/0003-custom-account-v3-until-default-account-has-erc-1271.md)).

### Minimal mempool v1 and sponsorship

The devnet-1 page plans "minimal mempool v1 (`PROOF`/`VERIFY` shapes only, paymasters out, expiry kept)". No EIP text exists for it yet. Besu decided its devnet-1 pool on 18 December in [besu#12324](https://github.com/besu-eth/besu/issues/12324). It "already admits only `[proof*, expiry_verify?, self_verify, (SENDER|DEFAULT)*]`, with no `pay` frame, so paymasters are already out." It also admits no deploy frames.

This raises the sponsorship risk. Our zero-ETH shape is a leanSPHINCS proof, a sponsor secp256k1 proof, the account's VERIFY, and a sponsor `pay` frame. A pool that admits no `pay` frame refuses it, whatever the EIP says about default-code sponsors. Consensus still accepts the shape. The sponsor signs the first 32 bytes of the SHAKE256 signing hash. We do not know the other clients' devnet-1 pools. The 16 December rows said SPECULATION. The status is now PLANNED for devnet-1. Our onboarding already deploys accounts with a separate EIP-1559 transaction, so the missing deploy frame does not block it.

### lean-sphincs #117 and the canonical account draft

[lean-sphincs #117][ls117] merged on 18 December as [`6d62508f`][ls117c]. It derives keys from a BIP-39 phrase through SLIP-0010 on path `m/44'/1272979177'/account'/0'/index'`.

- "The recovery phrase MUST have 24 words". "A wallet that sees the phrase MUST refuse to derive from one of another length."
- "After a restore, the count of the key in use, of index n, is unknown: with its next signature the wallet moves to the key of index n + 1."
- The test vector is `abandon` 23 times then `art`, at `m/44'/1272979177'/0'/0'/0'`, profile 10, no passphrase.
- "This document is not part of the scheme, of its Lean model or of the audit's scope."

No scheme parameter changed between `27c690a4`, the pin #12932 uses, and the lean-sphincs head on 18 December. The README still says "Under audit". We found no frozen-spec announcement.

The canonical account draft, [kassandraoftroy/lean-account at `85918e08`][leanacct], moved fast from 16 to 18 December. Its README says "`LeanAccount` is the default Frames wallet and the bootloader" and "This branch uses **40-byte leanSPHINCS keys**." ERC-1271 through HASCLAIM landed in [`b7ddb554`](https://github.com/kassandraoftroy/lean-account/commit/b7ddb5545e9c24c8c3e27eae71484b0a63774df5). "The default profile uses one ECDSA key and one leanSPHINCS key", and "Every initial signer is required." Its first-use flow puts a deploy frame in the validation prefix, which Besu's devnet-1 pool does not admit. The README is marked "EXPERIMENTAL" and "NOT SECURE". It has no release date. [PACE][pace] has no commits since 11 December, and its frames binding is still an outline.

### Receipts

[execution-apis #907][ea907] head [`a268a205`](https://github.com/ethereum/execution-apis/pull/907/commits/a268a20568296b21319f2564f46b34de003cc487) (17 December) adds a required per-frame `outcome` of `succeeded`, `rolledBack`, `failed` or `skipped`, which "must agree with status". It also encodes the devnet-1 claims. The PR is still open. EIP-8116 moved to PFI at ACDE #251 01:30:36 ([video](https://youtu.be/5zvvIdZe5fw?t=5232)) because the receipt format may change with frames.

### Qrypt's decisions

The team settled these on 19 December. Terms follow the [glossary](../../GLOSSARY.md).

1. **Start now.** Build the parts already merged upstream. Finish the rest when `tests-hegota-devnet@v1.0.0` and the blocker PRs pin them. Go live within about a week of that.
2. **Hard switch to devnet-1.** Existing users get a silent fresh start. Their old local data stays in storage, unused and never deleted. Every devnet-0 service retires at the switch, including `/inspect` lookups. There is no devnet-0 archive mode. See [ADR 0001](../adr/0001-hard-switch-to-devnet-1.md).
3. **The 24-word recovery phrase is the root of every key**, per #117. The words must be verified before the wallet opens. Passkey recovery stays. The encrypted backup file goes. Account N uses path level `account' = N-1`, and its address always comes from that account's first key. After any restore the wallet rotates to the next key index before it pays. See [ADR 0002](../adr/0002-recovery-phrase-is-the-root.md).
4. **Two key actions.** Rotate key moves to the next index and needs no new backup. Replace recovery phrase creates a new phrase and a new account, then moves test ETH, test USDC and tEUR in one sponsored atomic transaction. Other visible tokens are listed for a manual send. The old account stays usable from the old phrase.
5. **A custom account v3** until the default account supports ERC-1271. See [ADR 0003](../adr/0003-custom-account-v3-until-default-account-has-erc-1271.md).
6. **Sponsorship.** Try the sponsor `pay` frame on devnet-1 first. If the public pool refuses it, use a gas station. The sponsor tops up a low account with test ETH, and the account pays its own fee and repays the sponsor in test USDC.
7. **Limits.** Keep the 100 test USDC grant and the open mint. Add a per-IP onboarding limit of about five a day and a daily sponsor spend cap.
8. **One release.** Web, mobile PWA, extension and dapp connect ship together, after the automated suites pass on devnet-1.
9. **Developer preview** label in the app and on the landing page until the canonical PQ account and the January standards ship.
10. **Upstream engagement** under the Qrypt name. The drafts are in [outreach](outreach/). The team posts them.

Answers to the 16 December [open questions](#open-questions-for-the-qrypt-team) follow from these. Questions 1, 3 and 6 are settled by decisions 2, 3 and 9. Question 2 is settled by decision 5. Question 4 is yes, as drafts. Question 5 waits for the launch-day probe in decision 6.

## Sources reviewed

Call times are transcript times. For PQAI #001 the video time is the transcript time minus 8m37s, and each PQAI citation links the video at that second. For ACDE #250 the video is 7m01s behind the transcript. The other calls have matching clocks. Chat items give the chat time and the author.

| Source | Date | Links | Read |
|---|---|---|---|
| PQAI Community Call #001, App and Wallet Impact | 15 Dec | [Forkcast][pqai], [video](https://youtu.be/p0TJ1uDb5Pk), [pm#2343](https://github.com/ethereum/pm/issues/2343), [EIPsInsight](https://eipsinsight.com/calls/pqai/001) | Full transcript and chat |
| ACDT #105, #106, #107 | 30 Nov, 7 Dec, 14 Dec | [105][acdt105], [106][acdt106], [107][acdt107]; pm [#2320](https://github.com/ethereum/pm/issues/2320), [#2328](https://github.com/ethereum/pm/issues/2328), [#2342](https://github.com/ethereum/pm/issues/2342) | Full EL transcripts and chats |
| ACDE #249, #250 | 19 Nov, 3 Dec | [249][acde249], [250][acde250]; pm [#2285](https://github.com/ethereum/pm/issues/2285), [#2316](https://github.com/ethereum/pm/issues/2316) | Full transcripts and chats |
| PQ-EL #1, AA #7 and #8, PQTS #18 and #19 | 8 Dec, 20 Oct, 17 Nov, 11 Nov, 25 Nov | [PQEL 1][pqel1], [AA 7][aa7], [AA 8][aa8], [PQTS 18][pqts18], [PQTS 19][pqts19] | Full transcripts and chats |
| PQ-CL #10 | 15 Dec | [Forkcast][pqcl10], [pm#2344](https://github.com/ethereum/pm/issues/2344) | Skimmed for EL items |
| EIP-8141 | Pin `2a8d5a46`, master unchanged | [Pinned text][eip8141]; open PRs [#12930][e12930], [#12931][e12931], [#12932][e12932], [#12845][e12845], [#12882][e12882], [#12644][e12644], [#12617][e12617], [#12505][e12505], [#12041][e12041] | Diffed against our pin |
| execution-specs | Pin `58942c65b3` | [Test release v0.1.0](https://github.com/ethereum/execution-specs/releases/tag/tests-hegota-devnet%40v0.1.0) | No devnet-1 branch or test release yet |
| lean-sphincs | Head `8a409a96` | [README][lsreadme], [PR #90][ls90] merged, [PR #117][ls117] open | Parameters, limits, derivation |
| leanVM | 15 Dec | [bindings-v0.24.0][leanvm024] | 160-bit release |
| ethpandaops devnet specs | 14 to 16 Dec | [devnet-0][dn0], [devnet-1 draft][dn1] | Scope and checklist |
| execution-apis #907 | Head `ee6168bf` | [PR][ea907] | Receipt schema and `outcome` thread |
| PACE account interface | `6a9b85e6` | [ERC.md][pace] | Draft interface and bindings |
| ERC-8499 | Merged as Draft | [ERCs#2172][erc8499] | Competing derivation |
| pq.ethereum.org | `03858854` | [forks.json][pqforks], [personas.json][pqpersonas] | Public guidance |
| EF blog, PQAI #2 | 8 Dec | [Post](https://blog.ethereum.org/2026/12/08/pqai-2) | Timeline position |

**Status legend.** CONFIRMED means merged, shipped or stated as a decision. PLANNED means a target or intent from someone with authority, not yet decided. PROPOSED means an open pull request or a suggestion. SPECULATION means an idea floated with hedges, or our own inference.

## Roadmap updates

| Item | Status | Date or target | Source | What it means for Qrypt |
|---|---|---|---|---|
| leanSPHINCS moves to 160-bit: 40-byte key, 6,772-byte signature, 40-byte message | CONFIRMED in lean-sphincs, PLANNED for devnet-1 | Merged 14 Dec | [lean-sphincs #90][ls90]; [ACDT #107][acdt107] 00:23:23 | New keygen, so new keys, key hashes and CREATE2 addresses. Superseded 19 Dec: ACDE #251 put 160-bit in devnet-1 scope, pending #12932. There is no key hash any more. The raw key sets the address. |
| leanVM release with 160-bit schemes | CONFIRMED | 15 Dec | [bindings-v0.24.0][leanvm024] | Removes the blocker ACDT #107 named for devnet-1. Superseded 19 Dec: devnet-1 pins [bindings-v0.25.0][leanvm025], published 17 Dec. |
| Devnet-1 launch | PLANNED | 18 to 21 Dec | [ACDT #107][acdt107] 00:33:56; [devnet-1 draft][dn1] | New genesis and chain. Nothing carries over. Superseded 19 Dec: cut 21 Dec, launch 21 to 23 Dec ([devnet-1 page][dn1final]). |
| Devnet-1 runs the "final, mainnet-candidate" signature parameters | PLANNED | Devnet-1 | [devnet-1 draft][dn1]; [ACDT #107][acdt107] 00:34:50, Barnabas | The next port should be the last parameter port. Later changes need "a strong, security-driven reason". |
| SSZ frame transactions with a SHA-256 signing hash | PROPOSED, in the devnet-1 draft scope | ACDE #251 | [#12845][e12845]; [ACDT #107][acdt107] 00:52:06 | New serializer, signing hash and tx hash. Superseded 19 Dec: out of devnet-1. Devnet-1 uses RLP with SHAKE256. SSZ is decided at the 29 Dec ACDE. |
| HASCLAIM takes a memory offset and length | PROPOSED | Opened 15 Dec | [#12930][e12930] | Account runtime rewrite. Superseded 19 Dec: CONFIRMED in master through #12931. #12930 closed. |
| 40-byte signing hash, `TXPARAM(0x10)` for bytes 8 to 39 | PROPOSED | Opened 15 Dec | [#12931][e12931] | Signer and VERIFY code change. Superseded 19 Dec: merged in #12931, then replaced. The hash is SHAKE256 (#12954), and `TXPARAM` no longer returns it (#12958). VERIFY writes 40 zero bytes. |
| 0x81a3 on 160-bit, raw 40-byte key, 23,500 gas, same address | PROPOSED | Opened 15 Dec | [#12932][e12932] | Account stores the raw key, not `keccak256(pk)`. Superseded 19 Dec: the raw key is already in master at 36 bytes. Only the 40-byte size waits on #12932, still open and a devnet-1 blocker. |
| Final Hegotá scope | PLANNED | 17 Dec | [pm#2336](https://github.com/ethereum/pm/issues/2336); [ACDE #250][acde250] 01:38:50 | Settles most rows above. Superseded 19 Dec: ACDE #251 scheduled EIP-7851 and EIP-8151. The spec-freeze target is the 29 Dec ACDE, not guaranteed. |
| EL scope is EIP-8141, EIP-7851 and EIP-8151 | PLANNED, 8151 not decided | Hegotá | [PQAI][pqai] 00:11:59 ([video](https://youtu.be/p0TJ1uDb5Pk?t=202)), Toni; 00:55:42 ([video](https://youtu.be/p0TJ1uDb5Pk?t=2825)), Carlos | No EIP-8250 nonces, no EIP-8288 aggregation, no new verifiers. Superseded 19 Dec: CONFIRMED. EIP-7851 and EIP-8151 are SFI, EIP-8250 is declined, the new verifiers are PFI, default out. |
| Canonical leanSPHINCS verifier and canonical account, audited, with frames and ERC-4337 transports | PLANNED | Around January | [PQAI][pqai] 00:29:36 ([video](https://youtu.be/p0TJ1uDb5Pk?t=1259)), 00:30:27 ([video](https://youtu.be/p0TJ1uDb5Pk?t=1310)), 00:34:48 ([video](https://youtu.be/p0TJ1uDb5Pk?t=1571)), Derek Chiang | A standard account will exist that works on chains without frames. Ours works only where frames exist. |
| Bootloader factory, same address on every chain | PROPOSED, prototype | Unknown | [PQAI][pqai] 00:36:05 ([video](https://youtu.be/p0TJ1uDb5Pk?t=1648)) | Our salt-0 CREATE2 address would differ from a bootloader address |
| PACE account interoperability standard | PROPOSED, Draft, frames binding an open point | Unknown | [PACE ERC.md][pace]; [PQAI][pqai] 00:39:48 ([video](https://youtu.be/p0TJ1uDb5Pk?t=1871)) | Defines key storage and a `migrate` path our account lacks |
| Draft canonical account code | PROPOSED, "extremely early" | Unknown | [PQAI][pqai] chat 01:01:34, Kassandra, [lean-account](https://github.com/kassandraoftroy/lean-account) | Read before any account v3 work. Superseded 19 Dec: the draft now has 40-byte keys and ERC-1271, with a hybrid ECDSA plus leanSPHINCS default profile. Still experimental, no release date. |
| Wallets asked to wait for the standardization layer | PLANNED (guidance, not a rule) | "in January at some point" | [PQAI][pqai] 01:32:59 ([video](https://youtu.be/p0TJ1uDb5Pk?t=5062)) and 01:33:14 ([video](https://youtu.be/p0TJ1uDb5Pk?t=5077)), Ansgar | Do not ship a user-facing bespoke PQ account |
| Key derivation standard from BIP-39 through SLIP-0010 | PROPOSED | Opened 16 Dec | [lean-sphincs #117][ls117]; [PQAI][pqai] 01:09:25 ([video](https://youtu.be/p0TJ1uDb5Pk?t=3648)), Nico | Competes with [ERC-8499][erc8499]. Fits our seed-to-keygen model. Superseded 19 Dec: merged 18 Dec as [`6d62508f`][ls117c]. Qrypt adopts it ([ADR 0002](../adr/0002-recovery-phrase-is-the-root.md)). |
| `MAX_VERIFY_GAS` of 100k is a placeholder, 300k likely | PROPOSED ([#12644][e12644]) | Undecided | [PQAI][pqai] chat 01:08:06 and 01:08:22, lightclient; chat 00:48:23, Toni | Not a blocker for native leanSPHINCS. Superseded 19 Dec: 100k stays for devnet-1. Data cost no longer counts against it (#12617). #12644 is stale. |
| Receipts carry no tx-level status; #907 derives one; per-frame `outcome` requested | CONFIRMED in the pinned text; PROPOSED in #907 | Open | [EIP-8141 L297][eip8141r]; [#907][ea907]; [PQAI][pqai] 01:36:50 ([video](https://youtu.be/p0TJ1uDb5Pk?t=5293)), Daniel Gretzke | Our 28c689a fix matches the spec. Superseded 19 Dec: #907 head `a268a205` makes `outcome` a required field. Still open. |
| EIP-8151 ecRecover base gas 2,800; vouching in the next devnet | CONFIRMED (gas, [`aa898f9d`][e8151gas]); PLANNED (vouching) | 15 Dec; devnet-1 | [PQAI][pqai] chat 01:07:19, CPerezz | Low exposure for us. Superseded 19 Dec: EIP-8151 is SFI. Vouching is EIP-8565 `VOUCH` in the devnet-1 draft scope, pending ACDT #108. |
| No L1 acceleration for ML-DSA; SLH-DSA recommended for NIST needs | CONFIRMED (stated position) | n/a | [PQAI][pqai] 01:35:47 ([video](https://youtu.be/p0TJ1uDb5Pk?t=5230)), Ansgar | Do not revive the lattice Falcon profile |
| EIP-8288 aggregation in a quick follow-up fork (I*) | PLANNED, "tentative" | After Hegotá | [PQAI][pqai] chat 00:20:35, vitalik | Signature data stays expensive until then |
| Glamsterdam mainnet | CONFIRMED | 26 Jan 2027 | [ACDT #107][acdt107] 00:20:36 | New state costs before Hegotá |
| Hegotá mainnet | PLANNED | End Q1 or early Q2 2027 | [PQAI][pqai] 01:15:50 ([video](https://youtu.be/p0TJ1uDb5Pk?t=4033)), Derek; [EF blog](https://blog.ethereum.org/2026/12/08/pqai-2) favors Q1 | Plan on Q2 |
| Sepolia end of January, Hoodi mid February, mainnet early to mid March | PROPOSED | 2027 | [PQ-CL #10][pqcl10] 01:44:21, Barnabas | Fastest case in the record |
| Sponsored transactions dropped from the public mempool | SPECULATION. Superseded 19 Dec: PLANNED for devnet-1 | n/a. Devnet-1. | [ACDT #106][acdt106] 00:54:19, lightclient; [devnet-1 page][dn1final]; [besu#12324](https://github.com/besu-eth/besu/issues/12324) | Would hit zero-ETH onboarding. Superseded 19 Dec: "minimal mempool v1 … paymasters out". Besu admits no `pay` frame. Fallback is a gas station. |
| Early devnets suit stakers and infrastructure, not end users | PLANNED (guidance) | n/a | [PQAI][pqai] chat 01:00:21, Ansgar | Frame Qrypt as a developer preview |

## Product opportunities

1. **Implement the PACE frames binding.** The [PACE draft][pace] lists its EIP-8141 binding as an outline under "Open points". Qrypt already runs a frames account with a HASCLAIM VERIFY, rotation and ERC-1271. A working binding with wallet-side tests is a contribution the standard needs. Derek Chiang offered to add teams to the working groups ([PQAI][pqai] 00:45:14, [video](https://youtu.be/p0TJ1uDb5Pk?t=2197)). Joining is outward-facing and needs the team's approval.
2. **Be the first wallet re-pinned on devnet-1, as a developer preview.** Pari expects two to three devnets a week ([PQAI][pqai] 00:59:02, [video](https://youtu.be/p0TJ1uDb5Pk?t=3025)). Our reference-client harness and live canary can show what broke and how fast a wallet recovers. Publish this as evidence, not as a product launch.
3. **Bring the receipt case to execution-apis #907.** Uniswap Labs asked for a per-frame `outcome` field. lightclient said "let's think about that a little bit more" ([PQAI][pqai] 01:40:07, [video](https://youtu.be/p0TJ1uDb5Pk?t=5490)). Our Daisugi pair and the devnet-0 swap rollback in block 3343 are concrete cases. Posting needs the team's approval.
4. **Offer a 24-word recovery phrase on devnet-1.** [PR #117][ls117] feeds a 32-byte seed into keygen unchanged, which is exactly how our signer works. Devnet-1 is a fresh start, so adopting it there costs no user migration. Our independent TypeScript keygen can also cross-check the PR's test vectors.
5. **Ask the verifier-address question with a real account.** German (EVVM) asked whether a verifier parameter change after activation gets a new address ([PQAI][pqai] chat 01:06:32). Nobody answered. Our account shows the failure exactly. Rotation needs a claim from the current key, so an in-place change at 0x81a3 would strand it.

Leave four paths for later. A Safe co-signer would need 6.7 KB signatures, above the Safe Transaction Service limit of under 5 KB ([PQTS #19][pqts19] 00:23:16). Hardware wallets sign in 10 to 60 s and support Keccak only. A Falcon revival runs against the EF's lattice stance. EOA-migration onboarding depends on the unsettled EIP-7851 and EIP-8151.

## Action items

Owner is "Qrypt" throughout until the team assigns names. Code paths are file:line at HEAD `28c689a`.

### Now, before or at devnet-1

| # | Action | Owner | Trigger | Affected code |
|---|---|---|---|---|
| N1 | Freeze new account and envelope features on devnet-0. Prepare the devnet-1 port plan from the cross-reference table below. Do not build the envelope or account changes yet. | Qrypt | Today | Planning only. Superseded 19 Dec: build now the parts merged upstream. Hold the rest for the blocker PRs. |
| N2 | Record the ACDE #251 outcomes: 36-byte key or raw 40-byte key, SSZ and its hash, #12930 to #12932, EIP-7851 ratification, EIP-8151 inclusion, final scope | Qrypt | 17 Dec 14:00 UTC | This report. Superseded 19 Dec: done in the [19 December update](#19-december-update). |
| N3 | Prepare user-facing copy that devnet-0 wallets are a snapshot. Backups and passkey records are chain-bound and will not open on devnet-1. Update the landing figures when devnet-1 is pinned. | Qrypt | ACDE #251 confirms a devnet-1 crypto change | `app/src/lib/hegota/keys.ts:27-30`, `app/src/lib/hegota/driver.ts:81-82`, `app/src/components/landing/builders.tsx:36-40`. Superseded 19 Dec: a silent fresh start, no snapshot copy ([ADR 0001](../adr/0001-hard-switch-to-devnet-1.md)). |
| N4 | Keep devnet-0 running while ethpandaops keeps it. Keep the sponsor funded and the canary green. | Qrypt | Until devnet-0 retires | `deployments/705632405.json`, `scripts/hegota-canary.ts`. Superseded 19 Dec: Qrypt retires its devnet-0 services at the switch ([ADR 0001](../adr/0001-hard-switch-to-devnet-1.md)). |
| N5 | Probe two concurrent sponsored sends from two accounts through one sponsor. The pinned text limits a non-canonical paymaster to one pending transaction. We do not know whether an EOA payer counts. | Qrypt | This week, on devnet-0 | `app/api/sponsor.ts`, `packages/protocol/src/hegota-account/sponsor.ts` |
| N6 | Clean up leftovers in the port: two script asserts that still read the top-level receipt `status`, plus a stale README line. The wallet, inspector and dapp already judge by frames and read `status` only for receipts without frames. | Qrypt | With the port | `scripts/check-api.ts:235,263`, `packages/lean/hegota/README.md:3` |

### Prepare, next 2 to 6 weeks

| # | Action | Owner | Trigger | Affected code |
|---|---|---|---|---|
| P1 | Port the signer to the 160-bit set (N = 20, FORS 17 × 10, 40-byte message) against lean-sphincs vectors. Keep it offline until devnet-1 pins it. | Qrypt | Merged upstream, so a spike can start now | `packages/lean/hegota/scheme.ts:16-41,183-187`, `packages/lean/hegota/protocol.ts:18-31`, `packages/protocol/src/profiles.ts:36-44` |
| P2 | Account runtime v3 for HASCLAIM(verifier, offset, length), a raw 40-byte key in two slots and a 40-byte signing hash | Qrypt | #12930 to #12932 merged or in a devnet-1 test release | `packages/protocol/src/hegota-account/v2.ts:39-49,97-103,117-123,134-166`, `app/src/lib/hegota/chain.ts:84-87,112-116`, `packages/protocol/src/hegota-account/server.ts:30,51,66`. Superseded 19 Dec: the HASCLAIM and hash changes are in master, so v3 starts now ([ADR 0003](../adr/0003-custom-account-v3-until-default-account-has-erc-1271.md)). |
| P3 | SSZ codec, if #12845 lands | Qrypt | #12845 merged and EELS#4145 released. Superseded 19 Dec: not for devnet-1. SSZ is decided at the 29 Dec ACDE. | `packages/protocol/src/hegota.ts:68-142`, `packages/protocol/src/hegota-network.ts:17-53`, `app/src/lib/inspect/decode.ts:396-440`, `scripts/fixtures/*`, `spikes/hegota-client/*` |
| P4 | Set the signing limit to 130,687, read from the scheme profile instead of a literal. After any restore, rotate to a fresh key. | Qrypt | With P1 | `app/src/lib/hegota/keys.ts:133,139,253`, `packages/lean/hegota/scheme.ts:33-36` |
| P5 | Network record and fresh deployment for devnet-1, plus a read-only devnet-0 archive mode like Daisugi's | Qrypt | devnet-1 genesis published | `packages/protocol/src/hegota-network.ts:5-15`, `packages/protocol/src/hegota-account/index.ts:9-13`, `app/src/lib/connect/protocol.ts:32-35`, `extension/static/*`, `app/src/lib/wallet/registry.ts:17-56`, `scripts/deploy-hegota.ts`. Superseded 19 Dec: no devnet-0 archive mode ([ADR 0001](../adr/0001-hard-switch-to-devnet-1.md)). |
| P6 | Optional 24-word phrase per PR #117 as a new backup version | Qrypt | PR #117 merged, or EF picks a standard | `app/src/lib/hegota/keys.ts:176-261,289`. Superseded 19 Dec: #117 merged. The phrase is the root of every key, not an option, and the encrypted file goes ([ADR 0002](../adr/0002-recovery-phrase-is-the-root.md)). |
| P7 | Read the canonical account draft and PACE. Sketch an account that implements `IAccountActors`, `migrate` and the frames binding. | Qrypt | Canonical account public, target January | `packages/protocol/src/hegota-account/v2.ts` |
| P8 | Adopt the per-frame `outcome` field when #907 merges | Qrypt | #907 merged | `app/src/lib/hegota/driver.ts:118-128`, `app/src/lib/inspect/lookup.ts:225-246`, `app/src/routes/dapp.tsx:203-211`. Superseded 19 Dec: `outcome` is now required in the #907 head. Adopt once clients emit it. |
| P9 | Update proof gas from 21,300 to about 23,600 and re-measure fees | Qrypt | #12932 merged | `packages/protocol/src/hegota.ts:160`, `packages/protocol/src/hegota-account/v2.ts:174`, `packages/protocol/src/hegota-account/index.ts:32` |

### Monitor

| # | Item | Trigger to act | Affected code |
|---|---|---|---|
| M1 | `MAX_VERIFY_GAS` ([#12644][e12644]) and calldata exclusion ([#12617][e12617]) | Merged or in a devnet spec | `packages/protocol/src/hegota-account/v2.ts:378`. Superseded 19 Dec: #12617 merged. 100k stays for devnet-1. |
| M2 | Sponsorship rules: per-signer pending cap ([#12505][e12505]), canonical paymaster bytecode ([#12041][e12041]), any mempool restriction on sponsored transactions | Any of these merged or adopted for devnet-1 | `packages/protocol/src/hegota-account/sponsor.ts`, `app/api/sponsor.ts`, `v2.ts:313-322`. Superseded 19 Dec: triggered. Devnet-1 plans "paymasters out". Probe the `pay` frame on launch day, else use a gas station. |
| M3 | Verifier address policy after activation | Any answer on #12932 or an ACD | `v2.ts:97-103` (slot 0 verifier). Still unanswered 19 Dec. A question is drafted in [outreach](outreach/eips-12932-verifier-address.md). |
| M4 | EIP-8151 final shape and EIP-7851 ratification | Only if we add EOA migration or permit flows | None today. Superseded 19 Dec: both are SFI. EIP-8565 `VOUCH` joins devnet-1 if ACDT #108 agrees. |
| M5 | EIP-8288 in I* | Scheduled | Fee model |
| M6 | Timeline: Sepolia, Hoodi, mainnet | Dates set at ACD | Product plan |
| M7 | Safe Transaction Service signature limit; hardware signing times | Change announced | None today |
| M8 | pq.ethereum.org still shows "mid 2027" and 340,000 | Site update | None |

## Research notes

### leanSPHINCS parameters

| | Our pin (`e03316d`, 144-bit) | Upstream now (`b8baf1bf` and later, 160-bit) |
|---|---|---|
| Construction | FORS k=16, a=10; layers 18, 5, 5; WOTS+C v=36, w=16, T=340 | FORS k=17, a=10; layers 20, 5, 5; v=40, w=16, T=375 |
| Hash width N | 18 bytes | 20 bytes |
| Public key | 36 bytes | 40 bytes |
| Signature | 5,646 bytes | 6,772 bytes |
| Message | 36 bytes (digest plus 4 zero bytes) | 40 bytes |
| Context tag | `leanSPHINCS:n18:h5.5.18:k16a10w16v36T340` | `leanSPHINCS:160-v1` |
| Signing limit, standard / automated | 340,000 / 32,610,000 | 130,687 / 33,981,680 |
| Single-user SUF-CMA | 143 bits | 159 bits |
| EVM contract verifier | up to 82,952 gas | up to 91,330 gas warm, plus 2,500 cold |
| Keygen work, standard profile | 565,258 permutations | 628,748 permutations, about 11% more |

Sources are [lean-sphincs #90][ls90] and the [README at `8a409a96`][lsreadme]. The README says "Under audit" and "may change for security reasons". ACDT #107 gave a ~6.7 KB signature, a 40-byte key, Ledger Nano S+ signing ~15 s, keygen ~1.8 min and ~92k gas to verify on-chain without calldata ([ACDT #107][acdt107] 00:23:23 to 00:24:36). Our 2.2 s Node keygen should grow to about 2.4 s (our estimate). The [devnet-1 draft][dn1] still names leanVM 0.23.0 final with 5,646-byte signatures. It predates the 0.24.0 release, so treat 160-bit on devnet-1 as PLANNED, not CONFIRMED.

### EIP-8141 open pull request deltas

| PR | Change | Effect on us |
|---|---|---|
| [#12930][e12930] | Claim data becomes `key_len ‖ msg_len ‖ key ‖ msg ‖ proof`, 32 to 64 bytes each. HASCLAIM compares a memory slice by offset and length. | The runtime's three-word HASCLAIM call at `v2.ts:100-101` stops working. Superseded 19 Dec: closed. The content is in master through #12931. |
| [#12931][e12931] | Signing hash extends to 40 bytes from the same Keccak state. `TXPARAM(0x08)` still returns bytes 0 to 31. `TXPARAM(0x10)` returns bytes 8 to 39. 40 zero bytes select the full digest. | Signer signs 40 bytes. VERIFY builds a 40-byte message in memory. Superseded 19 Dec: merged, then the hash became SHAKE256 (#12954) and `TXPARAM` lost it (#12958). VERIFY writes 40 zero bytes. |
| [#12932][e12932] | 0x81a3 takes a 40-byte key, a 40-byte message and a 6,772-byte signature, 6,854 bytes in all, with no key hashing or padding. Gas 23,500. "Signers must count requests". New hash and verifier "activate together, not as successive versions of the same verifier address". | Key becomes the raw public key. 0x81a3 keeps its address with new semantics. Superseded 19 Dec: the raw key is in master already. What is left is the 40-byte size and 23,500 gas. Still open. |
| [#12845][e12845] | SSZ frame transactions. Proofs move to a separate list. | See the next section. Superseded 19 Dec: deferred past devnet-1. |
| [#12882][e12882] | Tx hash without proofs, domain-separated signing preimage | May be superseded by #12845. Superseded 19 Dec: the devnet-1 page lists #12974 instead. |
| [#12644][e12644] | `MAX_VERIFY_GAS` to 300,000. lightclient on 9 Dec: "we might not raise this value until a bit later". | Relief for contract verifiers only. Superseded 19 Dec: not in devnet-1, stale since 16 Dec. |

### SSZ signing hash

The [devnet-1 draft][dn1] lists [#12845][e12845] in scope. The signing hash would be `compute_ssz_sig_hash(tx.payload, DOMAIN_FRAME_TX, sha256)` with `DOMAIN_FRAME_TX = 0x06000008`. The tx hash becomes `keccak(0x06 ‖ hash_tree_root(tx))`, and the receipt becomes an SSZ type with the same three fields. At ACDT #107 three options were open: RLP as today, SSZ with SHA-256, and SSZ with Keccak and 40-byte words ([ACDT #107][acdt107] 00:52:06, Vitalik). lightclient wrote that this "is one of the things that we can't change again in the future" ([ACDT #106][acdt106] chat 01:44:15). Our fixed-length proofs already satisfy the rule that signers know every proof length in advance.

### Receipts

The pinned text says the `ReceiptPayload` "carries no transaction-level status" and that an interface "derives it" ([EIP-8141 L297][eip8141r]). Commit `28c689a` judges outcomes from per-frame statuses, which matches. [#907][ea907] derives `status` as 1 only if every frame has status 1. Its `FrameReceipt.status` is 1, 0, or 2 when skipped after a failed atomic batch. "Executed frames retain their status when a later frame causes batch rollback." So an approval rolled back by our swap batch still reads 1. A per-frame `outcome` of `succeeded | rolledBack | failed | skipped` was proposed on 14 Dec and backed by Uniswap on 15 Dec. Uniswap also noted the schema forbids extra fields, so adding `outcome` before #907 merges avoids a breaking change later.

### Signing limits and the local counter

The wallet uses the standard profile only. Its counter lives in localStorage per device, with the 340,000 literal at `keys.ts:133,139,253`. Backups and passkey records carry a snapshot of the count, so a restore misses only signatures made after the snapshot or on another device. [PR #117][ls117] says a restored wallet moves to the next key index. Our `rotate()` gives the same effect at the same address. Vitalik noted that exceeding the budget tenfold still leaves 144 bits ([PQAI][pqai] chat 00:39:22). Exhaustion is a low risk for one person. It matters for automated signers.

### Key derivation

[PR #117][ls117] (opened 16 Dec, open) derives a seed from a 24-word BIP-39 phrase through SLIP-0010 hardened HMAC-SHA512, master key string `leanSPHINCS seed`, path `m/44'/1272979177'/account'/0'/index'`. The 32-byte result goes to `keygen(S, profile)` as is. It calls itself "a wallet convention only", outside the audit scope. [ERC-8499][erc8499] uses HKDF-SHA512 with salt `HBKD/v1` instead. MetaMask called 8499 the only standard so far and said the EF does not like it ([PQAI][pqai] 01:05:41, [video](https://youtu.be/p0TJ1uDb5Pk?t=3424)). Daniel Rocha said 8499 "is moving in a good direction" (chat 01:08:00). Our keys come from `fresh()` at `keys.ts:289`, 32 random bytes with no phrase. Existing devnet-0 seeds cannot become phrases.

### PACE in brief

An account keeps keys as rows `actorId → (authenticator, scope)` at `keccak256(abi.encode(actorId, S))`. It emits `ActorSet` for every write and exposes `getActorConfig`, `getSignerConfig`, `setActors`, `actorStorage` and `migrate(newCode, actorIds, setup)`. An authenticator answers `authenticate(hash, data)` with an `actorId`. The leanSPHINCS `actorId` at this commit is `keccak256` of the 36-byte key, so it predates 160-bit. The account "does not store the public key". Under [#12932][e12932] a native HASCLAIM needs the raw 40-byte key at VERIFY time. Reconciling those two is an open design point (our reading). Our v2 has rotation and ERC-1271 but no `migrate`, no `ActorSet` and an ad hoc slot layout.

### Gas numbers

| Quantity | Today (devnet-0) | After the open PRs | Source |
|---|---:|---:|---|
| leanSPHINCS proof frame | 21,300 | about 23,600 | [#12932][e12932]; `v2.ts:174` |
| Sponsored payment PROOF + VERIFY | 35,400 | about 37,700 | Our arithmetic |
| Sponsored rotation PROOF + VERIFY | 56,700 | about 61,300 | Our arithmetic. Still under 100k. |
| Repeat self-paid payment (v1 canary), gas used | 385,184 (block 3129) | about 457,000 | Our estimate. 1,126 more bytes at 64 gas each. |
| Contract leanSPHINCS verifier plus our sponsor and account VERIFY | n/a | about 105,000 | Over a 100k cap. Native fits. |
| Falcon contract verifier plus sponsor | about 309,000 | same | Over even a 300k cap |
| Signature data on mainnet before aggregation | n/a | 200k to 300k, hedged | [PQAI][pqai] 00:25:13 ([video](https://youtu.be/p0TJ1uDb5Pk?t=996)), Toni |
| After EIP-8288 | n/a | about 20k to 30k | Same |

Final gas values are expected only at devnet-2, after benchmarks ([ACDT #107][acdt107] 01:01:46).

## Risks and dependencies

| Risk | Likelihood | Impact on our architecture | Affected code | Mitigation | Status |
|---|---|---|---|---|---|
| Devnet-1 breaks every signing path | High | Signer, codec, account and network all change at once | See the table below | Port after the spec is pinned. Keep devnet-0 alive. | PLANNED upstream. Superseded 19 Dec: CONFIRMED in master for account v2. Qrypt switches hard and retires devnet-0 services ([ADR 0001](../adr/0001-hard-switch-to-devnet-1.md)). |
| Our bespoke account is incompatible with the canonical account and PACE | High for anything user-facing | No import into other wallets. No same-address bootloader. | `v2.ts` runtime, `chain.ts:112-116` exact-code check | Keep v2 as a research vehicle. Converge on PACE and PR #117. | PLANNED upstream (January). Superseded 19 Dec: custom v3 as a developer preview until the default account has ERC-1271 ([ADR 0003](../adr/0003-custom-account-v3-until-default-account-has-erc-1271.md)). |
| A verifier changes parameters in place after activation | Low on devnets, unknown on mainnet | Accounts strand because rotation needs a claim from the current key | `v2.ts:97-103,117-123` | Ask upstream. Consider a second signer slot in v3. | Unanswered. Still unanswered 19 Dec. Question drafted for #12932. |
| Public mempool limits sponsored transactions | Medium to low. Superseded 19 Dec: high on devnet-1. | Zero-ETH onboarding stops working in the public pool | `sponsor.ts`, `app/api/sponsor.ts`, `v2.ts:313-322` | Probe N5. Canonical paymaster. Self-paid fallback. Superseded 19 Dec: probe the `pay` frame on launch day, else a gas station with a self-paid transaction that repays in test USDC. | PLANNED for devnet-1 ([devnet-1 page][dn1final], [besu#12324](https://github.com/besu-eth/besu/issues/12324)). Was SPECULATION and PROPOSED on 16 Dec. |
| Derivation standard splits between PR #117 and ERC-8499 | Medium | Phrases restore differently across wallets | `keys.ts` | Wait for the EF pick. Adopt on a fresh devnet. | PROPOSED. Superseded 19 Dec: #117 merged and Qrypt adopts it on devnet-1 ([ADR 0002](../adr/0002-recovery-phrase-is-the-root.md)). |
| Mainnet fees before aggregation | High until I* | Each sponsored transaction costs hundreds of thousands of gas | Fee and repay model | Price per transaction. Wait for EIP-8288. | PLANNED (I*) |
| Mainnet slips to May or June | Medium | Longer devnet phase | Planning | Plan on Q2 | SPECULATION |
| Receipt shape changes (`outcome`, SSZ receipt) | Medium | Small codec change | `driver.ts:118-128`, `lookup.ts:225-246` | Adopt when merged | PROPOSED. Superseded 19 Dec: `outcome` is required in the #907 head. |

## Cross-reference against the codebase

Change sizes run from a constant, to a codec change, to an account redeploy (new runtime bytes or key, so new CREATE2 addresses), to a fresh devnet deploy (new chain, contracts and vault profile).

| Upstream change | Qrypt surfaces | Change size |
|---|---|---|
| leanSPHINCS 160-bit ([#90][ls90]) | `scheme.ts:16-41,183-187`, `protocol.ts:18-31`, `profiles.ts:38-41`, `hegota.ts:153`, `v2.ts:150,269`, `keys.ts:27-28`, `builders.tsx:38-39` | Codec, then account redeploy (new key, key hash and address). Superseded 19 Dec: no key hash. The raw key sets the address. |
| 0x81a3 input and gas ([#12932][e12932]) | `hegota.ts:158-160`, `v2.ts:174`, `index.ts:32`, `protocol.ts:24-31` | Constant and codec |
| Raw 40-byte key instead of `keccak256(pk)` ([#12932][e12932]) | `v2.ts:39-40,100,166`, `server.ts:30,66`, `chain.ts:84-87` | Account redeploy. Superseded 19 Dec: the raw key is in master already (#12931), 36 bytes until #12932. |
| HASCLAIM by memory slice ([#12930][e12930]) | `v2.ts:48,97-103,117-123` | Account redeploy. Superseded 19 Dec: in master through #12931. |
| 40-byte signing hash ([#12931][e12931]) | `hegota.ts:129-142`, `profiles.ts:38`, `v2.ts:100,119` | Codec and account redeploy. Superseded 19 Dec: SHAKE256 (#12954), and `TXPARAM` no longer returns the hash (#12958). |
| SSZ encoding and SHA-256 signing hash ([#12845][e12845]) | `hegota.ts:68-142`, `hegota-network.ts:17-53`, `profiles.ts:34-44`, `decode.ts:396-440`, fixtures, `spikes/hegota-client` | Codec, large. Superseded 19 Dec: not in devnet-1. |
| New genesis and chain id | `hegota-network.ts:5-15`, `index.ts:9-13`, `connect/protocol.ts:32-35`, `extension/static/*`, `deployments/705632405.json` and importers, `keys.ts:27-30`, `driver.ts:81-82` | Fresh devnet deploy |
| Signing limit 130,687 | `keys.ts:133,139,253`, `scheme.ts:33-36`, `builders.tsx:39` | Constant |
| `MAX_VERIFY_GAS` 300k ([#12644][e12644]) | `v2.ts:378` | Constant |
| Receipt `outcome` ([#907][ea907]) | `driver.ts:118-128`, `lookup.ts:225-246`, `dapp.tsx:203-211`, `check-api.ts:235,263` | Codec |
| EIP-8151 gas 2,800 | None. Our contracts never call ecrecover. The sponsor verifies through 0x81a1. | None |
| Canonical account or PACE | Whole runtime, `chain.ts:112-116`, `server.ts:51` | Account redeploy |
| Derivation per [PR #117][ls117] | `keys.ts:176-261,289` | Codec, new backup version. Superseded 19 Dec: the phrase replaces the backup file. |

Paths are relative to the repository root. `v2.ts`, `index.ts`, `server.ts` and `sponsor.ts` sit in `packages/protocol/src/hegota-account/`. `hegota.ts`, `profiles.ts` and `hegota-network.ts` sit in `packages/protocol/src/`. `scheme.ts` and `protocol.ts` sit in `packages/lean/hegota/`. `keys.ts`, `chain.ts` and `driver.ts` sit in `app/src/lib/hegota/`.

## What to track next

| Date | Event | Look for | Source |
|---|---|---|---|
| 17 Dec, 14:00 UTC | ACDE #251 | Final scope, key format, SSZ and hash, #12930 to #12932, 7851 and 8151 | [pm#2336](https://github.com/ethereum/pm/issues/2336). Superseded 19 Dec: held. See the [19 December update](#19-december-update). |
| 18 Dec | PQ-CL #11 | Low relevance, CL only | [pm#2351](https://github.com/ethereum/pm/issues/2351) |
| 18 to 21 Dec | Devnet-1 launch | Genesis, chain id, test release, client images | [devnet-1 draft][dn1]. Superseded 19 Dec: cut 21 Dec, launch 21 to 23 Dec ([devnet-1 page][dn1final]). |
| 21 Dec, 14:00 UTC | ACDT #108 | Devnet-1 status and devnet-2 plan | [pm#2348](https://github.com/ethereum/pm/issues/2348) |
| 22 Dec | ACDC #194 | Public Q&A on timelines | [pm#2346](https://github.com/ethereum/pm/issues/2346) |
| 29 Dec, 14:00 UTC | ACDE #252, added 19 Dec | SSZ or RLP for devnet-2, spec freeze, ERC-1271 in the default account | [pm#2353](https://github.com/ethereum/pm/issues/2353), which still says 31 Dec |
| This week | EF frozen leanSPHINCS spec announcement | Whether it matches #90 | [PQAI][pqai] chat 01:39:06, Ansgar, hedged. None found by 19 Dec. |
| Ongoing | lean-sphincs audit | Any parameter change | [README][lsreadme] |
| Ongoing | [PR #117][ls117], [ERC-8499][erc8499] | Which derivation the EF backs | Repositories |
| Ongoing | [#907][ea907], [#12644][e12644], [#12505][e12505] | `outcome` field, verify cap, sponsor caps | Repositories |
| Ongoing | [PACE][pace] frames binding | Binding moves past outline | Repository |
| January 2027 | Canonical account release | Code, audit status, storage layout | [PQAI][pqai] 01:32:59 ([video](https://youtu.be/p0TJ1uDb5Pk?t=5062)) |
| 26 Jan 2027 | Glamsterdam mainnet | New state costs | [ACDT #107][acdt107] 00:20:36 |
| End Jan to mid Feb 2027 | Hegotá on Sepolia, then Hoodi | Dates confirmed or not | [PQ-CL #10][pqcl10] 01:44:21 |
| End Q1 to Q2 2027 | Hegotá mainnet | Activation date | [PQAI][pqai] 01:15:50 ([video](https://youtu.be/p0TJ1uDb5Pk?t=4033)) |

## Open questions for the Qrypt team

1. Do we tell devnet-0 users now that their wallet is a snapshot, and do we keep a read-only devnet-0 archive after it retires?
2. For devnet-1, do we port account v2 with the minimum changes, or wait and build a PACE-shaped account? We recommend the minimum port.
3. Do we add a 24-word recovery phrase on devnet-1 if PR #117 merges, next to the encrypted file and passkey?
4. Do we join the wallet interoperability working group and post our evidence on #907 and #12932 under the Qrypt name?
5. If the public mempool limits sponsored transactions, is zero-ETH onboarding still the headline?
6. Do we label Qrypt a developer preview until the January standard lands?

## Where Forkcast's summaries missed or overstated things

- **Verify cap.** The PQAI TLDR cites Nethermind's 300k benchmark. It omits Toni's "100k today, 300k likely with hegota" (chat 00:48:23) and lightclient's "We will set it to a safe number once the benchmarks are complete" (chat 01:08:22).
- **Verifier address.** German's question on in-place changes at 0x81a3 (chat 01:06:32, asked again at 01:43:49) appears nowhere, and it went unanswered.
- **Derivation promise.** Listed as a plain action item. Nico hedged with "should be able to", "something like this" and "probably", and the transcript labels him as Parithosh.
- **EL scope.** The TLDR reads as if EIP-8151 is settled. Carlos and Julian said it was not decided (00:55:42 ([video](https://youtu.be/p0TJ1uDb5Pk?t=2825)), 00:56:24 ([video](https://youtu.be/p0TJ1uDb5Pk?t=2867))).
- **Receipts.** The TLDR implies lightclient will review the `outcome` request. He committed only to review the claims-binding proposal and to "think about" outcomes.
- **Vouching.** CPerezz's "shipped in the next devnet for sure" (chat 01:07:19) and the dissent from frangio, Lumi and Safe are missing.
- **Canonical account.** Vitalik's chat answers that the canonical account can be "just a bootloader" and that "8141 allows you to have a leansphincs account with whatever logic you want" (chat 00:35:22, 00:45:48) are missing. They soften the standardization warning.
- **ACDT #107.** Forkcast reports a ~6.7 KB signature. The transcript number is garbled, and the repository says 6,772 bytes. Forkcast says devnet-1 adopts 160-bit, while the ethpandaops draft still lists 144-bit.
- **ACDT #106.** The joint devnet target was Friday 11 Dec. It launched on 14 Dec.
- **Timestamp.** The PQAI TLDR places Ansgar's standardization answer at 01:31:00. That is when the question starts. He speaks from 01:32:09 ([video](https://youtu.be/p0TJ1uDb5Pk?t=5012)).

[pqai]: https://forkcast.org/calls/pqai/001/
[acdt105]: https://forkcast.org/calls/acdt/105/
[acdt106]: https://forkcast.org/calls/acdt/106/
[acdt107]: https://forkcast.org/calls/acdt/107/
[acde249]: https://forkcast.org/calls/acde/249/
[acde250]: https://forkcast.org/calls/acde/250/
[pqel1]: https://forkcast.org/calls/pqel/001/
[aa7]: https://forkcast.org/calls/aa/007/
[aa8]: https://forkcast.org/calls/aa/008/
[pqts18]: https://forkcast.org/calls/pqts/018/
[pqts19]: https://forkcast.org/calls/pqts/019/
[pqcl10]: https://forkcast.org/calls/pqcl/010/
[eip8141]: https://github.com/ethereum/EIPs/blob/2a8d5a46622e01fe04eb602965c33fdd1cc6d57f/EIPS/eip-8141.md
[eip8141r]: https://github.com/ethereum/EIPs/blob/2a8d5a46622e01fe04eb602965c33fdd1cc6d57f/EIPS/eip-8141.md#L297
[e12930]: https://github.com/ethereum/EIPs/pull/12930
[e12931]: https://github.com/ethereum/EIPs/pull/12931
[e12932]: https://github.com/ethereum/EIPs/pull/12932
[e12845]: https://github.com/ethereum/EIPs/pull/12845
[e12882]: https://github.com/ethereum/EIPs/pull/12882
[e12644]: https://github.com/ethereum/EIPs/pull/12644
[e12617]: https://github.com/ethereum/EIPs/pull/12617
[e12505]: https://github.com/ethereum/EIPs/pull/12505
[e12041]: https://github.com/ethereum/EIPs/pull/12041
[e8151gas]: https://github.com/ethereum/EIPs/commit/aa898f9d7fb96663cb153d90f97319749a0bffa0
[ea907]: https://github.com/ethereum/execution-apis/pull/907
[ls90]: https://github.com/ethereum/lean-sphincs/pull/90
[ls117]: https://github.com/ethereum/lean-sphincs/pull/117
[lsreadme]: https://github.com/ethereum/lean-sphincs/blob/8a409a96de241246ebac21f4879e77e7e3c39d2c/README.md
[leanvm024]: https://github.com/leanEthereum/leanVM/releases/tag/bindings-v0.24.0
[dn0]: https://notes.ethereum.org/@ethpandaops/hegota-devnet-0
[dn1]: https://notes.ethereum.org/@ethpandaops/hegota-devnet-1-draft
[pace]: https://github.com/ethlabs-org/portable-account-core-interface/blob/6a9b85e6370002e0d211144f93aed26cdb58fbf0/ERC.md
[erc8499]: https://github.com/ethereum/ERCs/pull/2172
[pqforks]: https://github.com/ethereum/pq-website/blob/038588544d7dd619dbc058e35c787e843aa08736/src/content/pqai/forks.json
[pqpersonas]: https://github.com/ethereum/pq-website/blob/038588544d7dd619dbc058e35c787e843aa08736/src/content/pqai/personas.json
[acde251]: https://forkcast.org/calls/acde/251/
[acde251v]: https://youtu.be/5zvvIdZe5fw
[eip8141m]: https://github.com/ethereum/EIPs/blob/d2bd6d427490825147734314238257fd69b8e35e/EIPS/eip-8141.md
[dn1final]: https://notes.ethereum.org/@ethpandaops/hegota-devnet-1
[leanvm025]: https://github.com/leanEthereum/leanVM/releases/tag/bindings-v0.25.0
[c17e5]: https://github.com/ethereum/EIPs/commit/17e50434e1fa956e166e6904da52d7d704b8ed87
[cc157]: https://github.com/ethereum/EIPs/commit/c15747283ca41de73e920cbf6bc04c9423d424b9
[cc97a]: https://github.com/ethereum/EIPs/commit/c97a3d15c9bc08cfc01d02b2005c2e9b1f278895
[c870c]: https://github.com/ethereum/EIPs/commit/870c91f28b184b0d2202b796a16a3b32ec56d355
[ce206]: https://github.com/ethereum/EIPs/commit/e20631d9bdb1971a07c4670519237f5477c8d6cf
[cd108]: https://github.com/ethereum/EIPs/commit/d108f5a94fb08c857cedf548c426454b8eafeabf
[ccd68]: https://github.com/ethereum/EIPs/commit/cd68a8f704038dd75361225044e852582f1d4ed1
[cd2bd]: https://github.com/ethereum/EIPs/commit/d2bd6d427490825147734314238257fd69b8e35e
[e12946]: https://github.com/ethereum/EIPs/pull/12946
[e12947]: https://github.com/ethereum/EIPs/pull/12947
[e12954]: https://github.com/ethereum/EIPs/pull/12954
[e12958]: https://github.com/ethereum/EIPs/pull/12958
[e12966]: https://github.com/ethereum/EIPs/pull/12966
[e12971]: https://github.com/ethereum/EIPs/pull/12971
[e12972]: https://github.com/ethereum/EIPs/pull/12972
[e12973]: https://github.com/ethereum/EIPs/pull/12973
[e12974]: https://github.com/ethereum/EIPs/pull/12974
[e12975]: https://github.com/ethereum/EIPs/pull/12975
[ls117c]: https://github.com/ethereum/lean-sphincs/commit/6d62508f2339df4492dcfb134a72c4916d3de707
[leanacct]: https://github.com/kassandraoftroy/lean-account/tree/85918e08f40b8a62559ad7afdb301c110060f212
