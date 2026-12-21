# Intro to the PQ wallet working groups

**Draft. Not posted.** Qrypt posts this itself. For a Telegram message to Derek Chiang (Ethlabs), who offered at [PQAI #001](https://forkcast.org/calls/pqai/001/) 00:45:14 to add teams to the working groups. Copy Mislav (Ethlabs) if Derek prefers. At [ACDE #251](https://forkcast.org/calls/acde/251/) 01:48:03 Ansgar Dietrichs asked wallets not yet in touch to "do reach out".

---

Hi Derek, hi Mislav. Ansgar asked wallets that aren't in touch yet to reach out, so here we are.

We build Qrypt, a post-quantum wallet on the Hegotá devnets. It is a developer preview with test assets only, and it is not audited.

What runs on devnet-0 today:

- A frame-transaction account checked by leanSPHINCS through HASCLAIM on 0x81a3.
- New accounts hold no ETH. A sponsor pays the gas, and the account repays it in test USDC in the same transaction.
- Key rotation at the same address, ERC-1271 signing for dapps, atomic swaps and a browser extension.
- Passkey recovery.

We move to devnet-1 when it launches, with a 24-word phrase per lean-sphincs #117.

What we can contribute:

- Wallet-side tests on each devnet. Deploy, sponsored payment, rotation, a swap batch and ERC-1271, run against the live network.
- Feedback on the PACE frames binding from an account that already runs on frames.

What we'd like to ask:

1. **ERC-1271 in the default account.** ACDE #251 said it's wanted, and #12975 leaves it out for now. We would move to the default account once it has 1271.
2. **Sponsored transactions under minimal mempool v1.** The devnet-1 page says "paymasters out", and Besu's pool admits no `pay` frame. Will any public pool on devnet-1 admit an EOA sponsor's `pay` frame, or should wallets plan on a self-paid shape?
3. **Verifier address policy.** After activation, will a change to a verifier's parameters come with a new address? We're asking on EIPs #12932 too.

Happy to join whichever group fits.

Site https://www.qrypt.money. Code https://github.com/Qrypt-Foundation/Qrypt. Our notes on the December calls are in https://github.com/Qrypt-Foundation/Qrypt/blob/main/docs/research/pq-roadmap-dec-2026.md
