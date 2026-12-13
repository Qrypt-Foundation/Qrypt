# 11 · Fresh accounts and offline browser signing

[Research index](README.md) · [Local feasibility](feasibility.md) · 13 December 2026 · Daisugi devnet-0

**Two new accounts restored from disk in isolated Chromium sessions. See [study 12](live-payments.md) for the subsequent public funding and payments.** This is an integration harness for developers. There is no new customer-facing interface.

## Evidence

- At block [178655](https://explorer.daisugi.fyi/block/178655), [the network checks](../../spikes/first-payment/live/network.ts) confirmed chain 701563864 and the genesis hash, compared five contract code hashes and matched the lean account address against the factory view. Both addresses had zero balance, zero nonce and empty code. These conditions address the [contract-address error](faucet.md). They cannot prove eligibility under all faucet policies.
- [Wallet profiles](../../spikes/first-payment/live/profile.ts) pin the address inputs. Separate random seeds were encrypted with AES-GCM. The authenticated metadata binds the original address, profile, chain, genesis, factory, salt and code hashes. [Playwright](../../spikes/first-payment/live/offline.ts) starts a clean offline Chromium context, intercepts the only page load locally and blocks external requests. [Browser code](../../spikes/first-payment/live/browser.ts) rejects modified metadata and restores both accounts. [Node checks](../../spikes/first-payment/live/check.ts) agree on addresses, commitments and signing digests. The two environments share source code.
- At block [178665](https://explorer.daisugi.fyi/block/178665), [read-only calls](../../spikes/first-payment/live/probe.ts) to the [lean verifier](https://explorer.daisugi.fyi/address/0x6965c62ad830067492f1b5528aaef376a4ac4f76) and [Falcon verifier](https://explorer.daisugi.fyi/address/0x1a6b5134731c8412c47ac88eff29a9937a9c269a) accepted the correct browser signatures and rejected changed digests. The probes used chain 31337 in the signed message. Read-only calls produce no transaction hash. This tests verification, not public pool acceptance.
- The [faucet configuration](https://faucet.daisugi-devnet-0.ethpandaops.io/api/getFaucetConfig) specified a one-test-ETH minimum. The [payout check](../../spikes/first-payment/live/payout.ts) compares canonical receipt, amount, balance and code-free state. Payout provenance also needs the human session report.

## Test design and limits

One direct public claim funds lean. Its first payment sends 0.01 test ETH to the fresh standalone Falcon address. Falcon then sends 0.001 back. This tests receiving at both undeployed addresses and both self-paid activations. It tests direct faucet acceptance only for lean. Testing a second direct claim would require a separate faucet session before Falcon activation.

[Payment construction](../../spikes/first-payment/live/payment.ts) uses the observed base fee, a 1,000,000 wei tip and 19,000,000 wei of additional headroom with a 0.0001 test ETH total fee ceiling. [Submission](../../spikes/first-payment/live/send.ts) checks account state, pending nonce, fee coverage and a fresh browser signature, then writes an exclusive local attempt record before broadcasting. Confirmation checks every frame, payer, sender fee, recipient balance change, code and nonce at the inclusion block. Concurrent transfers in the same block can invalidate the delta check. Investigate before retrying. A recorded attempt blocks repeat sends even after a timeout.

Two disposable test accounts share an unlock file beside the backups inside a Git-ignored directory with restricted permissions. Anyone with that directory can spend the test funds. This demonstrates portable restoration with supplied key material. It provides no protection against compromise of the local machine. Production backups, passkeys, independent recovery and a full browser wallet remain outside this experiment. Never use real assets or existing wallet secrets.
