// Daisugi v2 public evidence only. Requires historical state, no local wallet.
import assert from "node:assert/strict";
import proofs from "./fixtures/daisugi-rotation.json";
import { encodeFunctionData, erc20Abi, toHex, keccak256, parseAbi, type Hex } from "viem";
import { rpc, getReceipt } from "@qpay/frametx";
import { identity } from "../app/src/lib/lean/account.ts";
import { usdc } from "../app/src/lib/lean/assets.ts";
import { checkNetwork, daisugi } from "../packages/protocol/src/profiles.ts";
import deployment from "../deployments/701563864.json";

const url = "https://daisugi.fyi/rpc";
const wallet = "0x839c06fffb61f5d0e096d45d2d6d00386b5d6508";
const recipient = "0x7faa0913c6204fe952912bf4a40925d08bdad60e";
const faucet = "0x7a40026a3b9a41754a95eec8c92c6b99886f440c";
const payout = 6n * 10n ** 18n;
const rotation = 180340;
const nextKey = "0x651fb3c56ca4674c78a66b7d22be16a6845e8c0e69892c25d7be773f9aebff15";
const cases = [
  // Block, transaction, sender nonce, frame count, net ETH excluding fees, net token units.
  [180302, "0x99b5c54aab9780f2da431771dafffbe3ead13b86bc0685689255ea9aab4c8d03", 0, 0, payout, 0n],
  [180308, "0xbfb794336dc92c521ed221dc0a4ba984b47dd8b2ffe22abd1914193f647c0435", 0, 3, -(10n ** 15n), 0n],
  [180317, "0x7b9647a3a8c6942b17d4faeb96269c5d9546763a6ebe4930d81dd664fa1a0b65", 2, 2, -(10n ** 14n), 0n],
  [180319, "0x231abcf09bc69918f57f243cf3bdb338bb9848f7c5ca33a9479cda02d4fe5b5a", 3, 2, -(10n ** 15n), 3015733n],
  [180321, "0x026c98728bcc5fae56a38ad0ea279b0dfb3ba39afec4a52172df4ff2359a50bf", 4, 4, 32971457739742n, -100000n],
  [rotation, "0xbaa3d335a843def56a91d44aab23514f5273f6157487707afd99d384bc6670b8", 5, 2, 0n, 0n],
  [180342, "0xb89a86952968300f53ca43c5074e538060454221a5dc2ac7a350f978e29edd26", 6, 2, -(10n ** 14n), 0n],
] as const;
const read = <T = Hex>(method: string, ...args: unknown[]) => rpc<T>(url, method, args);
const block = (height: number) => read<{ hash: Hex }>("eth_getBlockByNumber", toHex(height), false);
checkNetwork(daisugi, await read("eth_chainId"), (await block(0)).hash);
const id = identity("0xe9fb6f6e5da661fa93664043182aa7cc82288655b4685a057b143ed7d21e3a2e");
assert.equal(id.address.toLowerCase(), wallet);
const data = encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [wallet] });
async function snapshot(height: number) {
  const tag = toHex(height);
  const [balance, nonce, code, tokens] = await Promise.all([
    read("eth_getBalance", wallet, tag),
    read("eth_getTransactionCount", wallet, tag),
    read("eth_getCode", wallet, tag),
    read("eth_call", { to: usdc.address, data }, tag),
  ]);
  return { balance: BigInt(balance), nonce: Number(nonce), code, tokens: BigInt(tokens) };
}
// Replay both public self-check signatures against the same account and challenge.
async function checkProofs(height: number, active: "before" | "after") {
  for (const [key, proof] of Object.entries(proofs)) {
    const data = encodeFunctionData({
      abi: parseAbi(["function isValidSignature(bytes32,bytes) returns (bytes4)"]),
      functionName: "isValidSignature",
      args: [keccak256(toHex("Qrypt Daisugi wallet self-check v1")), proof as Hex],
    });
    const result = await read("eth_call", { to: wallet, data }, toHex(height));
    assert.equal(result, (key === active ? "0x1626ba7e" : "0xffffffff") + "00".repeat(28));
  }
}
type Tx = {
  from: string;
  to: string;
  value: Hex;
  nonce: Hex;
  type: Hex;
  chainId: Hex;
  frames: { target: string; value: Hex; data: Hex }[];
};
for (const [height, hash, nonce, frames, eth, tokens] of cases) {
  const [r, tx, b] = await Promise.all([
    getReceipt(url, hash),
    read<Tx>("eth_getTransactionByHash", hash),
    block(height),
  ]);
  assert(r && r.transactionHash === hash && r.blockHash === b.hash && Number(r.blockNumber) === height);
  assert.equal(Number(r.status), 1);
  const before = await snapshot(height - 1);
  const after = await snapshot(height);
  assert.equal(before.nonce, nonce);
  assert.equal(before.code, nonce ? id.runtime : "0x");
  assert.equal(after.code, frames ? id.runtime : "0x");
  assert.equal(after.nonce, frames ? nonce + 1 + (nonce === 0 ? 1 : 0) : 0);
  assert.equal(after.tokens - before.tokens, tokens);
  if (!frames) {
    assert.equal(tx.from.toLowerCase(), faucet);
    assert.equal(tx.to.toLowerCase(), wallet);
    assert.equal(BigInt(tx.value), payout);
    assert.equal(before.balance, 0n);
    assert.equal(after.balance, payout);
    console.log(height, "funded before deployment");
    continue;
  }
  assert.equal(BigInt(tx.chainId), daisugi.chainId);
  assert.equal(Number(tx.type), 6);
  assert.equal(Number(tx.nonce), nonce);
  assert.equal(tx.from.toLowerCase(), wallet);
  assert.equal(r.payer?.toLowerCase(), wallet);
  assert.equal(tx.frames.length, frames);
  assert.equal(r.frameReceipts?.length, frames);
  assert(r.frameReceipts?.every((f) => Number(f.status) === 1));
  assert(r.effectiveGasPrice);
  const fee = BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice);
  assert.equal(after.balance - before.balance + fee, eth);
  assert.equal(
    await read("eth_call", { to: wallet, data: "0x63ffab31" }, toHex(height)),
    height >= rotation ? nextKey : id.original,
  );
  const action = tx.frames.at(-1)!;
  if (height === rotation) {
    assert.equal(action.target.toLowerCase(), wallet);
    assert.equal(BigInt(action.value), 0n);
    assert.equal(action.data, "0xf605d759" + nextKey.slice(2));
    const events = r.logs as { address: string; topics: Hex[] }[];
    const event = events.find(
      (e) => e.address.toLowerCase() === wallet && e.topics[0] === keccak256(toHex("KeyRotated(bytes32,bytes32)")),
    );
    assert.deepEqual(event?.topics.slice(1), [id.original, nextKey]);
    await checkProofs(height - 1, "before");
    await checkProofs(height, "after");
    console.log(height, "same runtime, key rotated, both ERC-1271 results reversed");
    continue;
  }
  assert.equal(action.target.toLowerCase(), tokens ? deployment.uniswap.universalRouter.toLowerCase() : recipient);
  assert.equal(BigInt(action.value), eth < 0n ? -eth : 0n);
  if (!tokens) {
    const balance = async (n: number) => BigInt(await read("eth_getBalance", recipient, toHex(n)));
    assert.equal((await balance(height)) - (await balance(height - 1)), -eth);
  }
  console.log(height, frames, "frames passed, fee in wei", fee, "USDC delta in base units", tokens);
}
