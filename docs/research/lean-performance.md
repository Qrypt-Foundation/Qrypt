# 16 · Can leanSPHINCS sign in under 200 ms?

[Research index](README.md) · [Implementation and reproduction](../../spikes/first-payment/wasm/README.md) · 13 December 2026

**Yes for typical signing on this desktop.** The independent rerun on Apple M4, macOS, headless Chromium 156.0.8078.4 measured a **36.8 ms median** for WASM versus **964.2 ms** for TypeScript. The speedup was 26.2× on the same inputs. This measures the 7,740-byte Daisugi profile. The [newer Ethereum reference](lean-profiles.md) uses a different scheme instance.

| Stage | TypeScript median | WASM median | Samples |
|---|---:|---:|---:|
| Key setup | 1,074.4 ms | 41.6 ms | 5 |
| Warm signing | 964.2 ms | 36.8 ms | 15 |

The [Chromium benchmark](../../spikes/first-payment/wasm/scripts/bench-chromium.ts) excluded one warm-up key, timed three messages per measured key, and checked every output. All 18 signature pairs including warm-up agreed byte for byte. Signing ranged from 32.9 to 44.4 ms in this run. A separate [500-signature Node run](../../spikes/first-payment/wasm/README.md) reported 56.8 ms at p99. One other run had a 216 ms outlier. The target is a median goal, not a guaranteed deadline. These times exclude wallet unlock, transaction presentation, verification and network inclusion.

## What ties the benchmark to a wallet?

The [C port](../../spikes/first-payment/wasm/src/leansphincs.c) is compiled to an 11,814-byte module with SHA-256 `e1753edfabf09f665f47c1d1e88b6b75c876952d445f757fdebd81e3a51cb6bc`. The [equivalence tests](../../spikes/first-payment/wasm/test/equivalence.test.ts) passed all nine upstream key generation and signing cases plus two multi-message comparisons. The [account test](../../spikes/first-payment/wasm/test/account.ts) independently reproduced both public keys and six signatures from [study 15](programmable-lean.md). Four cover frame transactions and two cover application proofs. The Nethermind suite used the matching TypeScript signatures.

Use WASM in an isolated worker for the next prototype. Measure low-end phones, Safari, cold restore and memory lifetime before selecting a shipping implementation. Keep a separate verification step and usage accounting. The prototype retains secret material in linear memory and has no constant-time guarantee or independent audit. See [the design review](lean-security.md).
