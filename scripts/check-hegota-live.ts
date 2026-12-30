// Read-only: the network in networks.json answers with the recorded chain id and genesis, has a fresh head and the
// CREATE2 deployer, and every contract in deployments/current.json has code.
import assert from "node:assert/strict";
import { keccak256, type Address, type Hex } from "viem";
import { rpc } from "@qpay/frametx";
import { deployment } from "../packages/protocol/src/deployment.ts";
import { hegota as net } from "../packages/protocol/src/hegota-network.ts";
import { checkNetwork } from "../packages/protocol/src/profiles.ts";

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
assert(Math.abs(Date.now() / 1000 - Number(head.timestamp)) < 120, "the head is stale");
assert.equal(keccak256(code), net.deployerHash);

const { pools: _pools, ...uniswap } = deployment.uniswap;
const contracts: Record<string, Address> = {
  usdc: deployment.usdc as Address,
  ...Object.fromEntries(deployment.tokens.map((t) => [t.symbol, t.address as Address])),
  ...(uniswap as Record<string, Address>),
};
for (const [name, address] of Object.entries(contracts)) {
  assert.notEqual(await read<Hex>("eth_getCode", address, "latest"), "0x", `${name} has no code at ${address}`);
}
console.log("PASS", net.label, "head", Number(head.number), "genesis, CREATE2 deployer and", Object.keys(contracts).length, "contracts");
