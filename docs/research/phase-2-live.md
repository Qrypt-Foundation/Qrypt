# Phase 2 public Daisugi checks · 13 December 2026

Run `pnpm test:lean:live` from the repository root. The [check](../../scripts/check-lean-live.ts) uses a disposable in-memory signer and read-only calls to the [public RPC](https://daisugi.fyi/rpc). It needs no wallet files or Qrypt operator. The head must be fresh. The script pins calls to one block and checks its hash again at the end.

## Observed at block 180296

Block hash `0x018363d5c6e00499cb238041381a036bdf6c42575f2b833de64033d03fbd775e`. Quotes and balances will change.

- Chain ID, genesis, deterministic deployer and verifier matched the [Daisugi profile](../../packages/protocol/src/profiles.ts).
- The [wallet builder](../../app/src/lib/lean/account.ts) produced a first-payment digest. The bundled WASM signature passed local verification. Simulating just the deployment frame returned the predicted address and left no code behind.
- The deployed leanSPHINCS verifier accepted a signature over a wrapped application digest and rejected a one-bit change. The public RPC refused state overrides, so this exercises the verifier directly. ERC-1271 through the new account remains an inclusion follow-up.
- The [swap implementation](../../app/src/lib/swap.ts) quoted 3.015733 test USDC for 0.001 test ETH. A router call with a 3.000654 minimum succeeded in simulation. Doubling the quote as the minimum reverted. The caller was the [historical funded address](live-payments.md) supplied as an eth_call parameter. No key was loaded. This checks router behavior, leaving frame execution, balance changes and multi-call rollback unproven.

## Public wallet run

A separate disposable wallet created in the built web app restored to the same address in a new Chromium context. At block 180289 it had no code, funds or prior transactions. Restore and faucet eligibility are distinct checks. Keep backup material out of version control.

After a human faucet claim, verify the payout, empty code and zero nonce. With operator requests disabled, check first inclusion, runtime, fee payer, recipient balance and individual frame results. Restore again and verify the next spend omits deployment. Record public receipts only. Test sponsored sends separately since they require an operator. See [Phase 2 scope](phase-2.md).
