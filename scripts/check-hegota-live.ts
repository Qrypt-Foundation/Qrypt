import assert from "node:assert/strict";
import { keccak256, type Hex } from "viem";
import { rpc } from "@qpay/frametx";
import { hegota as net, rebuildHegota, type HegotaRpcTx } from "../packages/protocol/src/hegota-network.ts";
import { checkNetwork } from "../packages/protocol/src/profiles.ts";
import { verifyHegota } from "../packages/lean/hegota/protocol.ts";

const read = <T>(method: string, ...params: unknown[]) => rpc<T>(net.rpc, method, params);
type Block = { hash: Hex; number: Hex; timestamp: Hex };
const block = (tag: string) => read<Block>("eth_getBlockByNumber", tag, false);
const [chain, genesis, head, code] = await Promise.all([
  read<Hex>("eth_chainId"),
  block("0x0"),
  block("latest"),
  read<Hex>("eth_getCode", net.deployer, "latest"),
]);
checkNetwork(net, chain, genesis.hash);
assert(Math.abs(Date.now() / 1000 - Number(head.timestamp)) < 120);
assert.equal(keccak256(code), net.deployerHash);
const hash = "0x4188cdb635b23552cb5921013a273adb0d5c7f061dcebe49e310e491f3a3e7a8";
const json = await read<HegotaRpcTx>("eth_getTransactionByHash", hash);
assert.equal(json.hash, hash);
const { tx } = rebuildHegota(json);
assert.deepEqual(verifyHegota(tx), [true]);
assert.deepEqual(verifyHegota({ ...tx, nonce: tx.nonce + 1n }), [false]);
const receipt = await read<{
  transactionHash: Hex;
  blockNumber: Hex;
  blockHash: Hex;
  frameReceipts: { status: Hex }[];
}>("eth_getTransactionReceipt", hash);
assert.equal(receipt.transactionHash, hash);
assert.equal((await block(receipt.blockNumber)).hash, receipt.blockHash);
assert.equal(receipt.frameReceipts.length, tx.frames.length);
assert(receipt.frameReceipts.every((f) => Number(f.status) === 1));
console.log(
  "PASS Hegotá head",
  Number(head.number),
  "genesis, deployer, public proof, mutated nonce and receipt",
  hash,
);
