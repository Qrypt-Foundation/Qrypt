import assert from "node:assert/strict";
import { concat, toHex, type Address, type Hex } from "viem";
import { checkSponsorable, Flag, Mode, quoteUsdc, erc20Transfer } from "@qpay/frametx";
import { identity, build, chainId } from "../app/src/lib/lean/account.ts";
import { usdc, sponsor, rate } from "../app/src/lib/lean/assets.ts";
import { findRoute, swapCalls } from "../app/src/lib/swap.ts";
import { NATIVE, type UniswapDeployment } from "../app/src/lib/uniswap-v4.ts";
import deployment from "../deployments/701563864.json";
import artifact from "../app/src/lib/lean/account.json";

const account = identity(toHex(1, { size: 32 }));
const to = "0x4523452345234523452345234523452345234523";
const transfer = { kind: "send" as const, to: to as Address, value: 1250000n, token: usdc };
const first = build(account, 0n, transfer, 7n);
assert.equal(first.frames.length, 3);
assert.equal(first.frames[2].target, usdc.address);
assert.equal(first.frames[2].data, erc20Transfer(to, transfer.value));
assert.equal(first.frames[2].value, 0n);
assert.throws(() => build(account, 0n, { ...transfer, sponsored: true }, 7n));
const tx = build(account, 2n, { ...transfer, sponsored: true }, 7n);
const policy = {
  chainId,
  sponsor,
  usdc: usdc.address,
  usdcPerEth: rate,
  accountCodeHash: deployment.accountCodeHash as Hex,
  maxFeePerGasCap: 10n ** 10n,
  lean: { runtimePrefix: artifact.runtime as Hex, signatureBytes: 7740 },
};
const reads = { code: async () => account.runtime, usdcBalance: async () => 10000000n };
const result = await checkSponsorable(tx, policy, reads);
assert(result.ok);
assert.equal(result.fee, quoteUsdc(tx.fees.maxFee, rate));
assert.equal(tx.frames[2].data, erc20Transfer(sponsor, result.fee));
assert.equal((await checkSponsorable(tx, policy, { ...reads, code: async () => concat([account.runtime, "0x00"]) })).ok, false);
assert.equal((await checkSponsorable(tx, policy, { ...reads, usdcBalance: async () => 0n })).ok, false);
assert.equal((await checkSponsorable(tx, { ...policy, lean: undefined }, reads)).ok, false);
for (const change of [
  { data: erc20Transfer(to, result.fee) },
  { data: erc20Transfer(sponsor, 0n) },
  { limits: { execution: 1n, state: 0n } },
]) {
  const bad = structuredClone(tx);
  Object.assign(bad.frames[2], change);
  assert.equal((await checkSponsorable(bad, policy, reads)).ok, false);
}
const pools = deployment.uniswap as UniswapDeployment;
for (const [from, out] of [
  [NATIVE, usdc.address],
  [usdc.address, NATIVE],
  [deployment.tokens[0].address as Address, NATIVE],
]) {
  const route = findRoute(pools, from, out)!;
  const calls = swapCalls(pools, route, 123n, 100n, 2000000000n, { in: "in", out: "out" });
  const swap = build(account, 3n, { kind: "swap", value: 123n, minimum: 100n, expected: 101n, deadline: 2000000000n, calls }, 7n);
  assert.equal(swap.frames.length, from === NATIVE ? 2 : 4);
  assert.equal(swap.frames.at(-1)?.target, pools.universalRouter);
  assert.equal(swap.frames.at(-1)?.value, from === NATIVE ? 123n : 0n);
  for (const frame of swap.frames.slice(1, -1)) {
    assert.equal(frame.mode, Mode.SENDER);
    assert.equal(frame.flags, Flag.ATOMIC_BATCH);
  }
  assert.equal(swap.frames.at(-1)?.flags, 0);
}
console.log("PASS lean first token send, sponsor policy, atomic swap frames");
