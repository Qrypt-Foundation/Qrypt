# 14 · Security design review of the Daisugi leanSPHINCS signer

[Research index](README.md) · [Local feasibility](feasibility.md) · [Browser restore](browser-restore.md) · [Live payments](live-payments.md) · 13 December 2026 · Daisugi devnet-0, chain 701563864 · Code at `42af846` plus the untracked `spikes/first-payment/` tree

**The lean path can stay a test reference. It is not ready to hold value anyone cares about.** The signer matches the pinned EthLib specification on every vector we have. The on-chain account is immutable, has no rotation or recovery, and trusts a 14,000-byte third-party verifier whose source is not in this repository. The scheme's 2^30 signature limit is far away at human speed, but nothing counts signatures. The backup keeps its unlock key next to the ciphertext. Each of these is acceptable for disposable devnet funds and the README already says so. Each one blocks a release with real users. The gates at the end list what has to change.

This is a design review and a reading of the source. It is not an audit. No production security claim follows from it. I made no transactions or RPC calls, ran no offensive tests, and did not open `.qpay/`. The only network reads were public GitHub API reads of the pinned EthLib commit.

## Follow-up experiment · what survives a restore?

Run `node --test spikes/first-payment/security/policy.test.ts`. The [isolated test](../../spikes/first-payment/security/policy.test.ts) uses one deterministic test key and a deliberately tiny budget of three. A valid signature consumes one slot. A modified output is withheld by local verification. An interrupted request consumes the last slot. A separate database connection and a reopened database both refuse another request. A stale snapshot from after request one, however, allocates slot two again. The test passed, including the demonstration of rollback. This model cannot enforce a global usage limit across devices. Gates G2 and G3 remain open in the live harness.

All account-specific statements below describe the original NiceTry-style account used in study 12. Newly designed contracts need their own review. See [profile compatibility](lean-profiles.md) for the two verifier formats.

## How to read this

Each claim carries one of three labels.

- **Local** means I saw it in this repository's source, the [recorded run](../../spikes/first-payment/results.txt) or an earlier study's evidence.
- **Upstream** means a pinned primary source states it. The link carries the commit.
- **Recommendation** means my judgment. It is not evidence.

Where I infer something from bytecode or code paths without running it, the text says "inferred".

## What the lean path trusts

| Component | Where it lives | Who wrote it | How we pin it | Evidence status |
|---|---|---|---|---|
| Signer | [`lean/src/leansphincs.ts`](../../spikes/first-payment/lean/src/leansphincs.ts) | Qrypt, transcribed from EthLib | Source in repo | Local: 35 vectors pass |
| Specification | [EthLib Sphincs at `f0e41b6`](https://github.com/ethereum/EthLib/tree/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs) | Ethereum Foundation | Commit hash | Upstream |
| Test vectors | [`lean/vectors/ethlib`](../../spikes/first-payment/lean/vectors/ethlib/SHA256SUMS) | EthLib, plus one independent known answer | SHA-256 manifest | Local: provenance check is manual |
| Verifier contract `0x6965…4f76` | Daisugi state | Third party (NiceTry / RivaLabs lineage) | Code hash `0xcb18…7aa9` | Local: bytecode only, no source |
| Account implementation `0x8098…184d` | Daisugi state | Third party | Code hash `0xaca3…ab64` | Local: 250 bytes, disassembled below |
| Factory `0x605c…d7579` | Daisugi state | Third party | Code hash `0x050b…2abf` | Local: address prediction matches |
| Account proxy | 77 bytes per account | Factory output | Runtime equality before every send | Local |
| Signing digest | [`packages/frametx/src/tx.ts`](../../packages/frametx/src/tx.ts) | Qrypt | Source in repo | Local |
| Backup and unlock | [`live/profile.ts`](../../spikes/first-payment/live/profile.ts), [`live/local.ts`](../../spikes/first-payment/live/local.ts) | Qrypt | Source in repo | Local |
| Client admission | [Nethermind `af50ed19`](https://github.com/NethermindEth/nethermind/tree/af50ed19171295395ea12513f6d9464b782f4c5a) | Nethermind | Archive SHA-256 | Local: fixture run |

The [network checks](../../spikes/first-payment/live/network.ts) compare chain ID, genesis and all five dependency code hashes against the chain head before each send. They also refuse a stale head (more than 120 seconds old). That is the right shape. It protects against code drift. It says nothing about what the pinned code does.

## 1 · The signer against the specification

**Local.** The signer is a direct transcription of the EthLib Lean files. Each function names the definition it follows. The parameters match [Constants.lean](https://github.com/ethereum/EthLib/blob/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs/Constants.lean): n = 16 bytes, WOTS+C with w = 2 bits, v = 64, target sum 128, FORS 24 × 2^10, hypertree layers 8, 8 and 10. The module checks at load time that the signature size is 7,740 bytes. [The test](../../spikes/first-payment/lean/test/ethlib.test.ts) checks the SHA-256 of each vector file against the manifest, then compares key generation, signing and verification byte for byte. 35 of 35 pass.

**Upstream.** EthLib [proves correctness](https://github.com/ethereum/EthLib/blob/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs/README.md#L105-L196): every signature from `sign` verifies under the key from `keyGen`. It also proves unforgeability in the random oracle model, with forgery probability at most q / 2^127 for an adversary limited to 2^30 signing requests and q hash calls ([L173-L176](https://github.com/ethereum/EthLib/blob/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs/README.md#L173-L176)). The ported security model claims 127 bits up to 1,182,000,000 signatures. The [list of what is not proved](https://github.com/ethereum/EthLib/blob/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs/README.md#L197-L204) includes multi-key security and anything past 2^30 requests.

Three limits on what that buys us:

- **The proofs cover EthLib's definitions, not our TypeScript.** Our evidence that the transcription matches is 35 fixed vectors. Two of them are known answers from an independent implementation. The rest came from EthLib's own code. They check observable outputs for a few seeds and messages. They do not exercise many digest indices, counter values or FORS leaf patterns.
- **The bound is a classical random-oracle bound.** The pinned README does not state a quantum random-oracle bound. Do not describe the 127-bit figure as a proven post-quantum security level. Hash-based signatures are the conservative PQ choice, but "proved PQ-secure" overstates what this source says.
- **Provenance of the vector copies is a manual step.** The [experiment README](../../spikes/first-payment/README.md) tells a reader to diff the local directory against upstream. Nothing in CI does it.

### Deterministic signing and faults

**Upstream.** Signing is deterministic. `opt_rand` is `PK.seed`, so `R = PRF_msg(SK.prf, PK.seed, M')` ([Digest.lean L51-L55](https://github.com/ethereum/EthLib/blob/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs/Digest.lean#L51-L55)). **Local.** The signer does the same ([`prfMsg`](../../spikes/first-payment/lean/src/leansphincs.ts)).

Determinism has a useful consequence. Signing the same 32-byte digest twice yields the same signature, the same FORS instance and the same leaves. Rebroadcasting the same signed bytes needs no new signing request. Count any fresh request to the signer even if the digest repeats.

Determinism also has a known cost. Fault injection against SPHINCS-family signers can make one hypertree one-time key sign two different values. That leaks enough to graft a forged subtree ([Castelnovi, Martinelli and Prest, "Grafting Trees", ePrint 2018/102](https://eprint.iacr.org/2018/102)). A browser on a commodity machine is a weak fault-injection target, but a hardware signer or a hostile host is not.

**Local.** Nothing on the send path verifies a lean signature before it leaves the signer. [`check.ts`](../../spikes/first-payment/live/check.ts) verifies the probe signature in Node. [`send.ts`](../../spikes/first-payment/live/send.ts) only checks the digest and the signature length before broadcasting.

**Recommendation.** Verify every signature locally before releasing it. EthLib puts verification at 515 Keccak-f permutations, against roughly 940 ms for signing in [our benchmark](feasibility.md). Measure the extra latency on the target device. It catches faults and transcription bugs at the one point where a bad signature becomes public.

### Side channels and secret handling

**Inferred from local source.** Some variable work can be explained by values present in a completed signature. The WOTS+C counter search in `encode` hashes `PK.seed`, the address and the message, and all three are public. The chain lengths come from that codeword. FORS leaf choice comes from `H_msg` over `R`, the public key and the message, and `R` is published in the signature. The secret seed and `SK.prf` enter fixed-length hash inputs only. This does not establish what a timing observer can infer, particularly for interrupted requests. This is an argument from code structure. Nobody has measured it. It depends on viem's Keccak having no data-dependent timing, which I did not check.

**Local.** JavaScript cannot erase memory. The signer copies the seed into its context (`seed.slice()`) and keeps `SK.prf` for the object's lifetime. In the live harness the seed exists in the Node process and in the Chromium page at the same time. The header comment says it plainly: no constant-time guarantees, no signature counting, no key storage.

**Recommendation.** For a product signer, keep the seed in one isolated context, such as an extension service worker or a dedicated worker with no DOM. Drop the signer object after use. Treat a host compromise as total, because no software countermeasure here helps against one.

## 2 · Usage limits

**Upstream.** "Never sign more than 2^30 messages with one key … Nothing in EthLib counts signatures, so the caller must" ([README L89-L91](https://github.com/ethereum/EthLib/blob/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs/README.md#L89-L91)). The digest picks one of 2^26 FORS instances at random. Instances get reused, and every reuse weakens that instance.

**Local.** `SIGNATURE_LIMIT = 2 ** 30` is exported and never read. The Daisugi wallet harness has no usage counter.

Conservatively reserve a slot for every request, including repeated or interrupted requests. In particular, account for all of the following.

- each real transaction;
- each rebuild with a different nonce, fee or frame list, including fee bumps and the rebuild after a third-party deployment race;
- each probe signature over a chain 31337 digest ([`probe.ts`](../../spikes/first-payment/live/probe.ts), [`check.ts`](../../spikes/first-payment/live/check.ts));
- every signature made on any device or in any wallet holding the same seed.

The last item matters more here than usual. NiceTry's distribution derives addresses from the [same factory and the same leanSPHINCS profile](faucet.md). A seed imported into two wallets is one key with one shared budget. Neither wallet can see the other's count.

At one new digest per second, 2^30 lasts about 34 years. Ordinary human use will not reach it. Two cases can: automated signing, and a signing oracle, meaning any code path that signs a 32-byte value supplied by someone else.

**Do not mix this with the Hegotá numbers.** [Study 04](protocol.md) cites budgets of 340,000 and 32,610,000 digests from the [pinned EIP-8141 draft](https://github.com/ethereum/EIPs/blob/2a8d5a46622e01fe04eb602965c33fdd1cc6d57f/EIPS/eip-8141.md#L1753). Those belong to a different leanSPHINCS parameter set, with a 36-byte key and a 5,646-byte signature. They do not apply to the 7,740-byte Daisugi profile. The reverse also holds: a 2^30 assumption carried onto that chain would overstate the budget by a factor of about 33 to 3,000.

**Recommendation.** Keep a persistent, monotonic per-key counter on each device. Store it with the backup metadata. Warn at a low soft limit (2^20 is generous for a person), refuse automation that has no budget, and stop well below 2^30. A counter on one device cannot see another, so the product rule should be one active signing device per lean key. On this account, a key past its budget is retired by moving the funds, because the account cannot rotate (see section 3).

## 3 · Account, factory and verifier

### The implementation contract

**Local, inferred from disassembly.** I linearly disassembled the captured implementation bytecode in [`historical.json`](../../spikes/first-payment/nethermind/historical.json) (250 bytes). This is a reading of opcodes, not a decompilation audit. Opcodes `0xaa` and `0xb0`–`0xb5` are frame-transaction opcodes of the Daisugi client. The [client instruction definitions](https://github.com/NethermindEth/nethermind/blob/af50ed19171295395ea12513f6d9464b782f4c5a/src/Nethermind/Nethermind.Evm/Instructions/EvmInstructions.FrameTx.cs#L86-L125) confirm TXPARAM 8 returns the signing hash.

- When the caller is not the frame entry point `0xaa`, the contract stops on empty calldata, which accepts ETH, and reverts on anything else. **It has no `execute`, no ERC-1271 `isValidSignature`, no owner, no upgrade path and no recovery.**
- When the entry point calls it, the contract requires empty calldata. It checks a transaction parameter against its own address and checks its own code size is 77 bytes. It requires exactly one signature entry with a null signer, a null message and length `0x1e3c` (7,740).
- It reads the 32-byte public key from its own runtime code at offset 45, the bytes the factory appended. It loads the signing hash using TXPARAM 8. It then `STATICCALL`s the hard-coded verifier `0x6965…4f76` with selector `0xde12c640` (`verify(bytes32,bytes32,bytes)`), forwarding all gas.
- It requires the call to succeed, return exactly 32 bytes and return 1. Then it executes `APPROVE` with scope 3, which is execution and payment.
- The sweep found no `SSTORE`, `DELEGATECALL`, `CALL` or `SELFDESTRUCT`.

The account binds one public key permanently. **A leaked seed cannot be revoked. A lost seed cannot be recovered.** The only remedy for a suspected leak is to race the attacker and move the funds out with a signed transaction. This matches [study 10](feasibility.md)'s summary: the implementation lacks rotation and ERC-1271.

**Local.** The return check is strict, which is good. It needs `returndatasize == 32` and a value of exactly 1. A verifier that returned a nonzero failure code would not pass. Study 04 warns about the opposite pattern.

### The factory

**Local, inferred from disassembly.** The factory is permissionless and idempotent. `createAccount(key, salt)` checks the target's code size and runs `CREATE2` only when the target is empty. It exposes view functions that return the implementation address, the verifier address and the constant `0xcb18…7aa9`, which is the verifier's code hash. Anyone can deploy anyone's account first. The address commits to the key and the salt, so a front-run deployment changes only the nonce and frame layout of the next transaction. **Local.** The [lifecycle tests](../../spikes/first-payment/results.txt) cover this race (`lean-stale-first` rejected, `lean-rebuilt` accepted).

### The verifier

**Local.** The verifier is 14,000 bytes of third-party bytecode. We have no source, no reproducible build and no review. The evidence that it implements EthLib verification is behavioral:

- 24 of 26 EthLib verification vectors give the expected answer by `eth_call` in the local fixture. The two excluded vectors have short public keys or messages that ABI `bytes32` cannot carry.
- Two malformed lengths revert with custom error `0x2c33b568` and the actual length.
- A valid signature from another key, plus 12 single-bit flips across the randomizer, FORS and all three layers, all fail at the validation prefix.
- The live [probe](../../spikes/first-payment/live/probe.ts) at block 178665 accepted a fresh browser signature and rejected a changed digest.

Behavioral tests show it accepts what EthLib accepts on these inputs and rejects these 14 corruptions. They cannot show that it rejects everything EthLib rejects. The open cases are acceptance of malformed ABI encodings (non-canonical offsets, trailing bytes), behavior at counter values far from the least codeword, and a verifier that accepts some forgery class our flips never hit. The verifier is the single point that decides who spends the account. It deserves more scrutiny than the signer, because a signer bug fails loudly and a verifier bug fails silently.

**Recommendation.** Before any non-test use, get one of the following: verified source that reproducibly compiles to code hash `0xcb18…7aa9`, an independent review of the bytecode, or both. Meanwhile, add a differential harness. Feed the local `verify` and a forked `eth_call` the same random, mutated and malformed inputs (thousands, not 26) and require identical answers. That harness is read-only and needs no keys.

## 4 · What the signature binds

**Local.** `sigHash` is Keccak-256 over the type byte and the RLP of chain ID, nonce keys, nonce, sender, every frame (mode, flags, target, execution and state limits, value, data) and the fee caps. Signature bytes are replaced by their length ([`tx.ts` L56-L79](../../packages/frametx/src/tx.ts)). The fixture confirms the expected rejections: wrong chain (`InvalidTxChainId`), altered payment (prefix reverted), replay (nonce too low), and a valid signature from the wrong key.

**Local.** The harness signs real lean signatures over chain 31337 digests for probes. They cannot authorize a Daisugi transaction, because chain ID is in the digest. They are still valid leanSPHINCS signatures under the live key, over digests chosen by our own code.

**Recommendation.** Today the account accepts only transaction digests, so this is harmless. It stops being harmless once any lean message signing appears: ERC-1271 on a future account, app login, or the [account-auth](../../app/api/_account-auth.ts) style proof the Falcon path uses. Then a 32-byte app message and a 32-byte transaction digest must never be able to collide. Domain-separate every non-transaction signature, for example EIP-712 with the account address and chain ID. Never expose "sign these 32 bytes" to a page or a dapp.

## 5 · Key lifecycle and backups

**Local.** The [live harness](../../spikes/first-payment/live/local.ts) does the following:

- Generates each seed with `crypto.getRandomValues` (32 bytes) and a separate random 256-bit AES-GCM key in `unlock.bin`.
- Encrypts each seed with a fresh 96-bit IV. The additional authenticated data is the JSON identity: version, genesis, chain, profile, address, factory, salt, init-code hash and runtime hash ([`profile.ts`](../../spikes/first-payment/live/profile.ts)).
- On restore, decrypts, re-derives the full identity from the seed and refuses any mismatch. The browser check confirms that a backup with an incremented `version` fails authentication.
- Writes files with `wx` (no overwrite) and mode `0600`, in a `0700` directory under the Git-ignored `.qpay/`. `init` refuses to run twice.
- Signs inside an offline Chromium context with service workers blocked and a CSP of `default-src 'none'`, and fails if the page makes any request beyond the single intercepted load ([`offline.ts`](../../spikes/first-payment/live/offline.ts)).

These checks detect a modified authenticated field. They cannot detect wholesale replacement of the backup and its adjacent unlock file with another valid pair. Pin the expected address independently.

**What the backup does not provide.** The unlock key sits next to the ciphertext, so the encryption gives no confidentiality against anyone who has the directory. [Study 11](browser-restore.md) says so. The backup has no passphrase, no KDF, no hardware binding and no second copy. Lose the directory and the funds are gone, because the account cannot recover (section 3). The format is version 1 with no migration path written yet.

**Recommendations for a product backup**, in priority order:

1. Wrap the seed under a key the user holds apart from the file: a passkey with the WebAuthn PRF extension, or a strong passphrase through a memory-hard KDF. Keep the authenticated identity metadata exactly as now.
2. Require two independent backups and a restore drill on a second, clean device before showing a funding address. Study 11 restored on the same machine. [Study 09](first-payment.md) asks for a clean device.
3. Store the signature counter (section 2) and the profile version with the backup. Refuse to restore a lean key onto a second active device without an explicit handover.
4. Never send the seed or unlock material to a Qrypt server. Today nothing in the lean path does. Keep it that way as a test.
5. Show users plainly that a lean account has no recovery and no key rotation, before they fund it.

## 6 · Migration risks

**Local and Upstream.**

- **Daisugi will be retired.** [Study 04](protocol.md) records the sunset discussion with no fixed date. Funds on a lean account leave only by a signed transaction on Daisugi. For devnet ETH that is acceptable. It also means the "migration" of a lean account is always: make a new account elsewhere, then move the funds.
- **The next leanSPHINCS is a different scheme instance.** The pinned EIP-8141 draft uses a protocol verifier with a 36-byte key, a 5,646-byte signature and different usage budgets. Daisugi uses a contract verifier with a 32-byte key and 7,740-byte signatures. Keys, signatures, addresses and test vectors do not carry over. Our signer is not a signer for that profile.
- **Cross-profile key reuse.** It is tempting to derive the new profile's key from the same 32-byte seed. EthLib proves nothing about one seed used under two parameter sets ([not proved: multi-key](https://github.com/ethereum/EthLib/blob/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs/README.md#L197-L204)).
- **The verifier changes trust model.** A protocol precompile moves trust from third-party bytecode to client implementations. That is generally better, but it is a different set of things to verify, and the precompile "cannot be assumed callable like a general ERC-1271 verifier" (study 04).
- **Existing Qrypt Falcon accounts** use a different factory, verifier and backup format. Nothing in the lean path should touch them. [Study 09](first-payment.md) already requires that existing accounts keep their profile.

**Recommendations.**

- Version every profile: chain, genesis, factory, implementation, verifier code hash, parameter set and backup format. Refuse to sign under a profile the wallet does not recognize, as `network.ts` does now.
- Generate fresh, independent seeds for each new profile. Do not derive them from an old seed.
- Never migrate automatically. The user signs a transfer from the old account to a freshly restored, freshly verified new address.
- Record the old account's final usage count so nobody keeps signing with a retired key.

## Release gates

"Met" means met in the local experiment on disposable devnet funds. No gate below is met for real value.

| # | Gate | Status at `42af846` | Evidence or missing work |
|---|---|---|---|
| G1 | Signer matches the pinned spec | **Met locally** for 35 vectors | Add a differential run against EthLib's Python or C export over at least 10,000 random seed and message pairs. Automate the upstream diff of the vector directory. |
| G2 | Every signature verified before release | **Open** | Call local `verify` inside the signer before returning, and fail closed. |
| G3 | Usage accounting per key | **Open** | A persistent counter, a soft warning, a hard stop below 2^30, one active device per key, and no unbudgeted automation. |
| G4 | Verifier provenance | **Partly met**: code hash pinned, 24 vectors, 14 rejections | Verified or reproducible source for `0xcb18…7aa9`, or an independent review. A differential `eth_call` fuzz harness. |
| G5 | Account limits disclosed | **Open in product**, documented in research | UI states no rotation, no recovery and no ERC-1271 before funding. A per-account balance cap while G4 is open. |
| G6 | Backup confidentiality and durability | **Open**: integrity met, confidentiality not | Seed wrapped under a passkey or a KDF-protected passphrase. Two backups. A restore drill on a second clean device before showing the address. |
| G7 | Domain separation for non-transaction signing | **Not applicable yet** | Before any lean message signing, use typed, account- and chain-bound messages, and no raw 32-byte signing API. |
| G8 | Pre-sign state checks | **Met in harness** | Port genesis, code-hash, factory-prediction, nonce and pending-nonce checks, plus the attempt journal, into the wallet. Stop on unknown code. |
| G9 | Versioned profiles and safe migration | **Partly met**: version 1 metadata in AAD | A profile registry, independent seeds per profile, user-signed migration only, and the retired key's final count recorded. |
| G10 | Independent security review | **Open** | An external review of the signer, verifier, account and backup before any value beyond disposable test ETH. Until then, describe the lean path as experimental, as the [experiment README](../../spikes/first-payment/README.md) does. |

**Stop conditions.** Stop signing under any of these: a code-hash mismatch on any dependency, unknown code at the account address, a restored identity that differs from the backup metadata, a local verification failure, or a usage count past the soft limit with no user decision recorded.

## Sources

Pinned primary sources used in this review:

- [EthLib `Cryptography/Sphincs` at `f0e41b6`](https://github.com/ethereum/EthLib/tree/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs), in particular [README.md](https://github.com/ethereum/EthLib/blob/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs/README.md), [Constants.lean](https://github.com/ethereum/EthLib/blob/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs/Constants.lean), [Sign.lean](https://github.com/ethereum/EthLib/blob/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs/Sign.lean) and [Digest.lean](https://github.com/ethereum/EthLib/blob/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/EthLib/Cryptography/Sphincs/Digest.lean). Read through the GitHub API on 13 December 2026.
- [EthLib test vectors at the same commit](https://github.com/ethereum/EthLib/tree/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/tests/cryptography/sphincs), copied locally with a SHA-256 manifest.
- [leanSPHINCS note at `1538d0a`](https://github.com/TomWambsgans/sphincs.art/blob/1538d0a97845c3b771088f09561ddf7607b560a1/leanSPHINCS.tex), the parameter source EthLib cites. I did not read it independently.
- [FIPS 205](https://doi.org/10.6028/NIST.FIPS.205), the layout EthLib follows.
- [EIP-8141 at `2a8d5a4`](https://github.com/ethereum/EIPs/blob/2a8d5a46622e01fe04eb602965c33fdd1cc6d57f/EIPS/eip-8141.md), for the Hegotá-era profile, through [study 04](protocol.md).
- [Nethermind `af50ed19`](https://github.com/NethermindEth/nethermind/tree/af50ed19171295395ea12513f6d9464b782f4c5a), the client in the local fixture.
- [Castelnovi, Martinelli and Prest, "Grafting Trees: a Fault Attack against the SPHINCS framework", ePrint 2018/102](https://eprint.iacr.org/2018/102).

Local evidence: the [signer](../../spikes/first-payment/lean/src/leansphincs.ts), its [tests](../../spikes/first-payment/lean/test/ethlib.test.ts), the [lean fixture generator](../../spikes/first-payment/nethermind/lean.ts), the [recorded results](../../spikes/first-payment/results.txt), the captured contract code in [`historical.json`](../../spikes/first-payment/nethermind/historical.json), and the live harness files [`profile.ts`](../../spikes/first-payment/live/profile.ts), [`local.ts`](../../spikes/first-payment/live/local.ts), [`network.ts`](../../spikes/first-payment/live/network.ts), [`payment.ts`](../../spikes/first-payment/live/payment.ts), [`send.ts`](../../spikes/first-payment/live/send.ts), [`offline.ts`](../../spikes/first-payment/live/offline.ts), [`browser.ts`](../../spikes/first-payment/live/browser.ts), [`check.ts`](../../spikes/first-payment/live/check.ts) and [`probe.ts`](../../spikes/first-payment/live/probe.ts).

**Scope.** One Claude Opus 5.5 pass read the files above and the pinned EthLib sources, and disassembled two captured contracts. It made no transactions, chain calls or edits outside this file, and it did not access `.qpay/`. This is not a security audit.
