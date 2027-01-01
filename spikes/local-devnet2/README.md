# A local network with devnet-2's hashes

One execution client and one nimbus consensus node that hash frame transactions as EIP-8141 does since [b02c5f5f](https://github.com/ethereum/EIPs/blob/b02c5f5f8915879a3fad6748505c53c9709d3742/EIPS/eip-8141.md): SSZ tree hashes over RLP bytes. It shows whether real clients take Qrypt's transactions before devnet-2 exists. The images are the ones the client teams published for testing on [EIPs#12845](https://github.com/ethereum/EIPs/pull/12845#issuecomment-7893564092).

```sh
bash spikes/local-devnet2/up.sh                # nethermind, or geth, erigon, ethrex
pnpm build:contracts                           # the check deploys a test USDC
pnpm check:mempool --rules 8141-tree-hash-b02c5f5f --deploy-usdc
ENCLAVE=hegota-treehash bash spikes/local-devnet1/down.sh --engine
```

Frame transactions start about three minutes after the launch. Docker and Kurtosis are set up as in [local-devnet1](../local-devnet1/README.md#what-makes-it-work). The keys are the same too.

## Result, 2 January 2027

| Client | Payment | Gas station payment | Key rotation | Payment with the new key | The sponsor's `pay` shape |
| --- | --- | --- | --- | --- | --- |
| Nethermind `v2.4.0-preview+13f3c725` | included, 539,344 gas | included, 564,768 | included, 701,024 | included, 355,744 | refused |
| Geth `7f4d734` | included, 539,344 gas | included, 564,768 | included, 701,024 | included, 355,744 | refused |

- Every frame succeeded, and the station got back exactly what the payment owed.
- Both name a transaction by the hash our code computes.
- A payment signed under devnet-1's rules is refused.
- The gas is what our code expects, plus 3,000 for each transaction: these builds still charge devnet-1's base cost of 12,000, and the EIP says 9,000.

## What it does not show

These are test builds from before the final merge, each alone on its network. The public mempool's rules, reservoir gas ([EIPs#12981](https://github.com/ethereum/EIPs/pull/12981)) and the claim format ([EIPs#13074](https://github.com/ethereum/EIPs/pull/13074)) can still change. Erigon and ethrex were not run. Repeat this on the devnet-2 images, and run the release's own reference client, before the release check may name these rules.
