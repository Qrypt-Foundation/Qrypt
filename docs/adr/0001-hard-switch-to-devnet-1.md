# Hard switch to Hegotá devnet-1

Hegotá devnet-1 regenerates every key and the genesis, and EIP-8141 master already makes every account v2 transaction invalid. Nothing on devnet-0 can carry over, so Qrypt moves every surface to devnet-1 at once. A returning user gets a silent fresh start. The wallet opens as new and shows no migration step. Their devnet-0 data stays in local storage, unused and never deleted. Every Qrypt devnet-0 service retires at the switch, including `/inspect` lookups. Devnet-0 evidence lives on only in the repository's research artifacts.

## Considered options

- **A read-only devnet-0 archive mode**, as we kept for Daisugi ([report 28](../research/pq-roadmap-dec-2026.md), action P5). Rejected. Devnet-0 holds only test assets, and an archive doubles every network-dependent path in the wallet, the extension and the services.
- **Telling users their devnet-0 wallet is a snapshot.** Rejected for the same reason. The assets have no value, and a notice adds a step for nothing.

## Consequences

A devnet-0 user who comes back sees an empty new wallet and must create or restore one on devnet-1. Their old local data could still be read by a later tool, because it is never deleted. The same happens when a network relaunches under its old name: local data belongs to one chain ID and genesis.

Decided 19 December 2026. Sources are in the [19 December update](../research/pq-roadmap-dec-2026.md#19-december-update).
