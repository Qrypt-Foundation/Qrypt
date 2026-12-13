// Read-only Daisugi smoke test. No stored keys, faucet access or broadcasts.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createPublicClient, custom, concat, encodeAbiParameters, hexToBytes, keccak256, toHex, type Hex } from "viem";
import { CREATE2_DEPLOYER, rpc, sigHash } from "@qpay/frametx";
import { appDigest, build, identity, verifier } from "../app/src/lib/lean/account.ts";
import { usdc } from "../app/src/lib/lean/assets.ts";
import { findRoute, quote, swapCalls } from "../app/src/lib/swap.ts";
import { minOut, NATIVE, type UniswapDeployment } from "../app/src/lib/uniswap-v4.ts";
import deployment from "../deployments/701563864.json";
import { checkNetwork, daisugiLean as spec } from "../packages/protocol/src/profiles.ts";
import { WasmLeanSphincsSigner } from "../packages/lean/wasm-signer.ts";
import { verify } from "../packages/lean/leansphincs.ts";

const endpoint = "https://daisugi.fyi/rpc";
const read = <T = Hex>(
  method: "eth_chainId" | "eth_getBlockByNumber" | "eth_getCode" | "eth_call",
  ...params: unknown[]
) => rpc<T>(endpoint, method, params);
type Block = { number: Hex; hash: Hex; timestamp: Hex; baseFeePerGas: Hex };
const block = (tag: string) => read<Block>("eth_getBlockByNumber", tag, false);
const [chain, genesis, tip] = await Promise.all([read("eth_chainId"), block("0x0"), block("latest")]);
checkNetwork(spec.network, chain, genesis.hash);
assert(Math.abs(Date.now() / 1000 - Number(tip.timestamp)) < 120, "Stale head");
const tag = tip.number;
for (const [address, hash] of [
  [CREATE2_DEPLOYER, spec.deployerHash],
  [verifier, spec.verifierHash],
] as const)
  assert.equal(keccak256(await read("eth_getCode", address, tag)), hash);
console.log("Verified network and dependencies at", Number(tag), tip.hash);

const wasm = readFileSync(new URL("../app/src/lib/lean/signer.wasm", import.meta.url));
const signer = new WasmLeanSphincsSigner(new WebAssembly.Module(wasm), randomBytes(32));
const id = identity(toHex(signer.publicKey));
const amount = 10n ** 15n;
const tx = build(
  id,
  0n,
  { kind: "send", to: "0x4523452345234523452345234523452345234523", value: amount },
  BigInt(tip.baseFeePerGas),
);
const message = hexToBytes(sigHash(tx));
assert.equal(verify(signer.publicKey, message, signer.sign(message)), true);
const result = await read("eth_call", { to: CREATE2_DEPLOYER, data: tx.frames[0].data }, tag);
assert.equal(result, id.address.toLowerCase());
assert.equal(await read("eth_getCode", id.address, tag), "0x");
console.log("Local first-payment signature and simulated CREATE2 address match");

const digest = appDigest(id.address, keccak256(toHex("Qrypt read-only check")));
const proof = signer.sign(hexToBytes(digest));
async function validate() {
  const data = concat([
    "0xde12c640",
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes" }],
      [id.original, digest, toHex(proof)],
    ),
  ]);
  return read("eth_call", { to: verifier, data }, tag);
}
assert.equal(await validate(), toHex(1, { size: 32 }));
proof[0] ^= 1;
assert.equal(await validate(), toHex(0, { size: 32 }));
console.log("Deployed verifier accepted original and refused changed proof");

const client = createPublicClient({
  transport: custom({
    request: async ({ method, params }) => {
      assert.equal(method, "eth_call");
      return read("eth_call", params[0], tag);
    },
  }),
});
const pools = deployment.uniswap as UniswapDeployment;
const route = findRoute(pools, NATIVE, usdc.address);
assert(route);
// Root and app resolve viem with different peer dependency types.
const q = await quote(client as unknown as Parameters<typeof quote>[0], pools, route, amount);
const minimum = minOut(q.amountOut, 50);
assert(minimum > 0n);
const prepare = (floor: bigint) =>
  swapCalls(pools, route, amount, floor, BigInt(tip.timestamp) + 120n, { in: "ETH", out: "USDC" });
const calls = prepare(minimum);
assert.equal(calls.length, 1);
const [{ to, value, data }] = calls;
assert.equal(to, pools.universalRouter);
assert.equal(value, amount);
// This funded historical devnet account provides simulation context only.
const from = "0x7a40026a3b9a41754a95eec8c92c6b99886f440c";
assert.notEqual(await read("eth_getCode", to, tag), "0x");
await read("eth_call", { from, to, value: toHex(amount), data }, tag);
const impossible = prepare(q.amountOut * 2n)[0];
await assert.rejects(read("eth_call", { from, to, value: toHex(amount), data: impossible.data }, tag), /revert/i);
assert.equal((await block(tag)).hash, tip.hash);
console.log("Simulated router call, quoted USDC base units", q.amountOut, "minimum", minimum);
