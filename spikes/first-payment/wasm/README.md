# leanSPHINCS WASM signer experiment

Experimental only. This is a port of [../lean/src/leansphincs.ts](../lean/src/leansphincs.ts) to freestanding C, compiled to WebAssembly. It covers key setup and signing, and verification stays in TypeScript. The port uses the same profile, with Keccak-256 truncated to 16 bytes, WOTS+C (w=4, v=64, sum 128), FORS 24 × 2^10 and layers 8, 8, 10. It produces the same 7740-byte signatures. Nothing outside this folder is modified. The sibling signer, its EthLib vectors and its verifier are imported read-only.

**Result (Apple M4, 2026-12-13): warm signing takes 37–39 ms median, against about 935–1008 ms for the TypeScript signer, a ~25× speedup. Key setup drops from about 1.0–1.1 s to 42–43 ms.** These are measured in Node 24.15.0 and headless Chromium 156.0.8078.4 on the same inputs. Every signature pair is byte-identical. The EthLib key_gen and sign vectors pass.

## Commands

Run from the repository root after `pnpm install --frozen-lockfile`. Use Node 24. Signing has no network access, wallet, RPC or secrets. Every seed is a public test value derived from a fixed string.

```sh
# 1. In one shell session: pinned toolchain in a throwaway directory outside the repo (npm ci from the checked-in lockfile, ~100 MB).
export LEAN_WASM_TOOLCHAIN=$(spikes/first-payment/wasm/scripts/toolchain.sh)

# 2. Build build/leansphincs.wasm (prints its SHA-256) and the self-contained Chromium bundle.
node spikes/first-payment/wasm/scripts/build.mjs

# 3. Byte equivalence: 9 EthLib key_gen/sign vectors + 2 keys x 3 messages against the TypeScript signer (~11 s).
node --test spikes/first-payment/wasm/test/equivalence.test.ts

# 4. JS vs WASM on the same inputs: 1 warmup key + 5 keys x 3 messages (~25 s each).
node_modules/.bin/tsx spikes/first-payment/wasm/scripts/bench-node.ts 5 3
node_modules/.bin/tsx spikes/first-payment/wasm/scripts/bench-chromium.ts 5 3   # repo's Playwright Chromium, headless

# 5. WASM-only tail: 500 warm signatures from one key, each verified by the TypeScript verifier.
node_modules/.bin/tsx spikes/first-payment/wasm/scripts/soak.ts 500
```

Step 4 in Chromium needs the Playwright browser that the repository already uses (`node_modules/.bin/playwright install chromium`). The page is about:blank with every request aborted. The bundle inlines the module, so nothing is served.

## Measurements

Apple M4, macOS, Node v24.15.0 arm64, HeadlessChrome 156.0.8078.4. "Setup" is `new …Signer(seed)`: expandKey plus the 1024-leaf top tree. For WASM it also includes `WebAssembly.Instance` with fresh memory. "Sign" is a warm signature from an existing signer, which builds the FORS trees, two 256-leaf lower trees and three WOTS+C grinds. Key 0 is a warmup and is excluded. The rows below cover 5 keys and 15 signatures per implementation.

| | Node JS | Node WASM | Chromium JS | Chromium WASM |
|---|---|---|---|---|
| compile module (once) | – | 1.7–4.8 ms | – | 2.4–2.8 ms |
| instantiate (per key) | – | 0.02–0.04 ms | – | 0.2–0.3 ms |
| first setup after compile | – | 56.7 ms | – | 43.5–44.0 ms |
| first sign after compile | – | 37.1 ms | – | 36.9–39.0 ms |
| setup, median | 1027–1130 ms | 42.3–43.3 ms | 1099–1127 ms | 42.1–42.6 ms |
| warm sign, median | 935–982 ms | 38.1–38.6 ms | 978–1008 ms | 36.9–37.6 ms |
| warm sign, max of 15 | 1129–1725 ms | 45.8–54.6 ms (one 155 ms) | 1163–1219 ms | 44.0–44.9 ms |

The ranges span 3–4 runs of steps 4 and 5. The soak in Node gave n=500, min 33.1, median 40.1, p90 47.3, p99 56.8 and max 59.2 ms, with wall time equal to process CPU time.

Why signing time varies: WOTS+C grinds a counter until the 64 digits sum to 128. Across the 15 benchmark signatures the three layers needed 5,011 to 69,795 encode attempts in total, with a median of 28,168. The slowest soak signatures needed about 131k to 149k attempts and ran 57–59 ms. That cost is the same in JS, because the counter is part of the signature. Two wall-time outliers did not reproduce: one 155 ms sign in an early Node bench, and a 216 ms maximum in a soak that ran while the machine's load average was 5.8 from other work. A rerun showed wall equal to CPU, so the likely cause is scheduling (efficiency cores or contention) rather than the module. Budget about 60 ms for compute and leave headroom for a busy main thread.

Each WASM signature does about 290k Keccak-f[1600] permutations, so roughly 0.13 µs each. The sibling JS spends most of its time in viem's keccak and in per-hash allocation (`concatBytes`, `subarray`, a new ADRS array for each hash). The C code reuses one scratch buffer and writes the ADRS in place.

## What is here

- [src/leansphincs.c](src/leansphincs.c): freestanding C with no libc. Each function names the TypeScript function it mirrors. The unrolled Keccak-f[1600] round was written for this port.
- [src/wasm-signer.ts](src/wasm-signer.ts): `WasmLeanSphincsSigner(module, seed)` with `.publicKey` and `.sign(msg)`. It has the same length checks (RangeError) as the TypeScript signer.
- [src/bench-core.ts](src/bench-core.ts): shared by Node and Chromium. It runs the same seeds and messages through both signers, asserts byte equality, and verifies each signature with the sibling `verify`.
- [test/equivalence.test.ts](test/equivalence.test.ts) checks every key_gen and sign vector in `../lean/vectors/ethlib` against its SHA256SUMS entry, including the rejected short seed and short message, plus the JS-vs-WASM cases.
- [scripts/](scripts/) holds the toolchain install, build, the Node and Chromium benchmarks and the soak.
- build/ is generated and git-ignored.

## Provenance

- The algorithm comes from the sibling TypeScript, which transcribes ethereum/EthLib at commit f0e41b61ed6349f7ae35e8a4528c7da847bf27a8 (CC0-1.0). Conformance is checked against the same pinned EthLib vectors, verified by SHA-256.
- The compiler is [`@yowasp/clang` 22.0.0-git20695-13](https://www.npmjs.com/package/@yowasp/clang), LLVM, Clang and wasm-ld compiled to WebAssembly and run by Node. It has no dependencies. npm integrity is `sha512-nNIUdoQKrttdSEvO7gpkgczB1fhRtiWEqxYNJHloD9EBf0HBu1bvcYnkTYTmUacXDItRGTFWnogWKnfSe+04Cg==`, recorded in [scripts/toolchain-lock.json](scripts/toolchain-lock.json). The tool was chosen because this machine has Apple clang without wasm-ld, and has no Rust or Emscripten.
- The bundler is esbuild 0.25.12, locked in the same file. It is used only for the Chromium bundle.
- Install uses `npm ci --ignore-scripts` into `mktemp -d`. Nothing is added to the workspace's package.json or lockfile.
- Flags are `--target=wasm32 -O3 -std=c11 -ffreestanding -nostdlib -Wl,--no-entry -Wl,--strip-all`, with a 64 KiB stack and 256 KiB initial memory. No SIMD and no threads. The output is 11,814 bytes with SHA-256 `e1753edfabf09f665f47c1d1e88b6b75c876952d445f757fdebd81e3a51cb6bc`. Two builds from independent `npm ci` installs were byte-identical.

## Limits

- This is a test signer, like its TypeScript source. It has no constant-time guarantee and no signature counting (the 2^30 limit is the caller's job). It has no production security review.
- The seed, SK.prf and all tree nodes stay in linear memory until the instance is garbage-collected. Nothing zeroes them, and `slice()` copies only the public key and the signature out. An instance holds exactly one key.
- Signing only. Verification and the vectors' verify cases stay in TypeScript, and every WASM signature here was checked by the sibling verifier.
- All measurements come from one machine (M4) and one browser engine (Chromium/V8). There are no Safari/JavaScriptCore, Firefox, mobile or low-end CPU numbers. Headless Chromium on the main thread is not a real page under load. In a UI, run it in a Worker.
- There are no WASM SIMD or threads, so further gains are possible, for example by hashing independent WOTS chains in parallel lanes. They were not needed for the 200 ms target.
- Equivalence evidence covers 9 upstream vectors, 2 test keys × 3 messages, and 6 keys × 3 messages in each benchmark run, all byte-identical. It is strong evidence, not a proof. The C port could still differ on inputs never exercised, such as counters ≥ 2^24 or tree indices near 2^18.

## Account integration check

After building, run `node_modules/.bin/tsx spikes/first-payment/wasm/test/account.ts` with solc 0.8.30 available as described in the [custom account README](../custom/README.md). The [comparison](test/account.ts) regenerates the TypeScript fixture and decodes four signed envelopes. It compares both public keys, the first payment, repeat payment, rotation, replacement-key spend and two account-bound ERC-1271 proofs. All six WASM signatures matched byte for byte and passed TypeScript verification. This test uses only public keys and seeds from the deterministic fixture. It does not sign with any user account.
