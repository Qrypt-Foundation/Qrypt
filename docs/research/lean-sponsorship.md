# USDC-sponsored payment · Daisugi block 180372

The restored web wallet [sent 0.1 test USDC](https://explorer.daisugi.fyi/tx/0x50e49a2bf7cf6239019ae90f5f40836774add21ae95277d82fd09492b467ac16) to the earlier disposable account. The browser called a local instance of the [sponsor handler](../../app/api/sponsor.ts) using the configured Daisugi test sponsor. The wallet submitted the resulting transaction to the public RPC. No production API was deployed or exercised.

All four frames succeeded. The wallet approved execution, the sponsor approved payment, and the wallet transferred the repayment followed by the requested amount. Nonce advanced from 8 to 9. The wallet held test ETH throughout, so this run does not establish admission with a zero ETH balance.

| Account | ETH change in wei | Test USDC change |
| --- | ---: | ---: |
| Wallet | 0 | −0.139034 |
| Recipient | Not checked | +0.100000 |
| Sponsor | −332,832,329,810 | +0.039034 |

The [policy](../../packages/frametx/src/sponsor.ts) quotes the maximum fee at the configured rate with rounding up. The USDC charge is fixed before submission and can exceed the actual gas cost. A later payment failure may still leave the sponsor repaid. The wallet uses leanSPHINCS while the optional sponsor uses secp256k1.

Run `pnpm test:lean:execution` for [historical checks](../../scripts/verify-lean-execution.ts) covering frame scopes, repayment calculation, fee payer, account nonce, sponsor and wallet ETH changes and all three USDC balance changes.
