# Custom account v3 until the default account supports ERC-1271

EIP-8141 master already breaks account v2, so Qrypt needs a new account for devnet-1. We build a custom account v3 that keeps v2's behaviour (rotation, `approveHash` and ERC-1271 `isValidSignature`) on the new claim format and the raw 40-byte key. We move to the protocol default account once it supports ERC-1271. Qrypt signs for dapps through ERC-1271, and the default account proposed in [EIPs #12975](https://github.com/ethereum/EIPs/pull/12975) leaves it out. "The default code answers frames only."

## Considered options

- **The default account without ERC-1271.** It gives rotation, batching and sponsorship for free. Rejected for now. Dapp signing would stop, and safe transfers of ERC-721 and ERC-1155 tokens to the account would revert. ACDE #251 said 1271 is wanted ("That feels like a pretty critical, feature to support"), so this may change soon.
- **The canonical lean-account draft** ([`85918e08`](https://github.com/kassandraoftroy/lean-account/tree/85918e08f40b8a62559ad7afdb301c110060f212)). It has 40-byte keys and ERC-1271. Rejected for now. Its default profile requires an ECDSA key next to the leanSPHINCS key, its first use needs a deploy frame that Besu's devnet-1 pool does not admit, and it is marked "EXPERIMENTAL" and "NOT SECURE" with no release date.

## Consequences

Qrypt keeps a bespoke account. At the PQAI wallet call Ansgar Dietrichs asked wallets to wait for the January standard before shipping one, so Qrypt stays a developer preview. Moving to the default account later is a separate migration that we have not designed.

Decided 19 December 2026. Sources are in the [19 December update](../research/pq-roadmap-dec-2026.md#the-protocol-default-account-12975).
