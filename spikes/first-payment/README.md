# First payment with the operator offline

[Evidence and decision](../../docs/research/feasibility.md) · Daisugi devnet-0 profile · experimental only

From the repository root, use Node 24, the repository's pnpm version, Foundry with native solc 0.8.30, curl, tar and .NET SDK 10 (tested with 10.0.405). Set SOLC to the absolute compiler path if it is outside PATH and the usual svm locations.

```sh
pnpm install --frozen-lockfile
./spikes/first-payment/run.sh
```

On Apple Silicon without .NET, substitute `./spikes/first-payment/run.sh --temporary-sdk` for the last line. This requires shasum and several GB of temporary space. The script downloads a checksum-pinned SDK in that mode. Forge may fetch solc. The script extracts a SHA-256-pinned [Nethermind archive](https://github.com/NethermindEth/nethermind/tree/af50ed19171295395ea12513f6d9464b782f4c5a) into a disposable directory and restores NuGet packages. It pins Microsoft.Bcl.Cryptography to 10.0.16 in that copy to address [GHSA-jhxf-6qff-p2jg](https://github.com/advisories/GHSA-jhxf-6qff-p2jg). NuGet transitive dependencies are not fully locked. SourceLink warnings are expected for the source archive. NETHERMIND_TARBALL and QRYPT_SDK_TARBALL can point to cached archives with the same checksums. Investigate any checksum change before using a new archive.

**Never fund a fixture address.** All generated keys are public test material. The suite sends nothing to an RPC. It uses chain 31337 locally for fresh signatures and the original chain ID for one already mined envelope. The fixture funds accounts by editing in-memory state. No wallet, credentials, faucet session or running node is required.

## Inspect a result

- [Signer tests](lean/test/ethlib.test.ts) check 35 [EthLib vectors](https://github.com/ethereum/EthLib/tree/f0e41b61ed6349f7ae35e8a4528c7da847bf27a8/tests/cryptography/sphincs) against the local manifest. Compare the upstream directory to lean/vectors/ethlib excluding SHA256SUMS to check provenance.
- [Generators](nethermind/lifecycle.ts) create signed transactions. [Nethermind tests](nethermind/QryptFirstPayment.cs) decode and execute them. A failed assertion exits the runner. Read the QRYPT rows for encoded bytes, declared prefix work, per-frame gas, total receipt gas and installed code bytes. Expected rejections are assertions.
- [Historical capture](nethermind/historical.ts) is optional and read-only. To independently recapture the transaction, run the following with access to Daisugi historical state.

```sh
capture=$(mktemp)
node_modules/.bin/tsx spikes/first-payment/nethermind/historical.ts > "$capture" && cmp "$capture" spikes/first-payment/nethermind/historical.json
```

For signer tests alone use `node --test spikes/first-payment/lean/test/*.test.ts`. For setup and signing latency use `node_modules/.bin/tsx spikes/first-payment/benchmark.ts`. Neither command needs .NET. These signers and accounts have no production security review.

## Public receipt verification

Run `node_modules/.bin/tsx spikes/first-payment/live/verify-public.ts` to check the [three public transactions](../../docs/research/live-payments.md) without creating a wallet. Requires historical Daisugi RPC access.

## Separate Daisugi browser experiment

[Study 11](../../docs/research/browser-restore.md) covers the live network checks. The live folder is separate from the public test keys above. It creates new local credentials. Use disposable devnet funds only. Keep the entire ignored .qpay/daisugi-first-payment-v1 directory private. Both the JSON files and unlock.bin are required. The unlock file is stored beside the encrypted files for this test.

Run from the repository root with workspace dependencies and Playwright Chromium installed. Run init only once per fresh checkout. It refuses to overwrite an existing directory.

```sh
node_modules/.bin/tsx spikes/first-payment/live/init.ts
node_modules/.bin/tsx spikes/first-payment/live/check.ts
node_modules/.bin/tsx spikes/first-payment/live/status.ts
node_modules/.bin/tsx spikes/first-payment/live/probe.ts
node_modules/.bin/tsx spikes/first-payment/live/send.ts lean review
```

Only after verifying the address and backup, use the [Daisugi faucet](https://faucet.daisugi-devnet-0.ethpandaops.io/) for the lean address printed by status. Check the returned transaction hash with `node_modules/.bin/tsx spikes/first-payment/live/payout.ts HASH`.

The following commands **broadcast test transfers** when the final argument is send. Verify the first receipt before the return leg. If interrupted, replace send with receipt to check the saved hash. Never delete an attempt record to retry blindly.

```sh
node_modules/.bin/tsx spikes/first-payment/live/send.ts lean send
node_modules/.bin/tsx spikes/first-payment/live/send.ts falcon review
node_modules/.bin/tsx spikes/first-payment/live/send.ts falcon send
```

Reproduce the pinned standalone artifact with native solc 0.8.30 on PATH or set SOLC. Run `node spikes/first-payment/live/build.mjs | cmp - spikes/first-payment/live/inline.json`.

## Programmable account experiments

Run `./spikes/first-payment/run.sh --experiments` from the repository root. On Apple Silicon without a system SDK, use `./spikes/first-payment/run.sh --experiments --temporary-sdk`. These commands add the [custom lean account](custom/README.md) and [same-address transition](migration/README.md) to the baseline cases. All keys are public test fixtures. Both account designs assume Daisugi-era opcodes and pinned verifier code. Neither changes an existing wallet.

The runner builds two projects from the pinned Nethermind archive. The [processor tests](nethermind/QryptFirstPayment.cs) check payer, fees, account runtime, nonce and recipient deltas. For accounts with ERC-1271 fixtures, they check the active and inactive keys and a changed message. They also check that an unrelated caller cannot execute the same rotation calldata. The [pool test](nethermind/QryptBudget.cs) submits decoded transactions to the client's actual FrameTxVerifyGasFilter at the default setting and 500,000 work gas, with 500,000 state gas. This one filter is only part of transaction admission. A passing filter test can contain individual transactions expected to be rejected.

Two focused checks also run independently.

- `node --test spikes/first-payment/security/policy.test.ts` demonstrates a local request counter, signature withholding and the limit of restoring from stale state. Included in the main test suite.
- `node spikes/first-payment/compatibility/check.mjs` checks ABI and signature incompatibility with a different upstream leanSPHINCS profile. It downloads checksum-pinned reference files and uses Forge with solc 0.8.39 in a temporary directory. See the [profile comparison](../../docs/research/lean-profiles.md).

For the separate [WASM signer benchmark and wallet equivalence checks](wasm/README.md), build the pinned module first. [Study 16](../../docs/research/lean-performance.md) records the desktop measurements.
