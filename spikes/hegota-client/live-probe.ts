// Read-only probe of Hegotá devnet-0: chain identity, the CREATE2 deployer, and simulation (eth_call and
// eth_estimateGas with a balance override) of a signed first spend plus negative controls. Never sends anything.
// The key is the public test fixture, so the account is worthless. Prints one JSON report.
import { hexToBytes, keccak256, toHex, type Hex } from "viem";
import { LeanSphincs, signHegota } from "../../packages/lean/hegota/protocol.ts";
import { FIXTURE_SEED } from "../../packages/lean/hegota/fixture.ts";
import type { HegotaTx } from "../../packages/protocol/src/hegota.ts";
import { build, CREATE2_DEPLOYER, CREATE2_DEPLOYER_RUNTIME, hegotaDevnet0, identity, maxGas } from "../../packages/protocol/src/hegota-account/index.ts";

const READ_ONLY = new Set(["eth_chainId", "eth_getBlockByNumber", "eth_getCode", "eth_getBalance", "eth_getTransactionCount", "eth_call", "eth_estimateGas", "web3_clientVersion"]);
async function q(method: string, params: unknown[]) {
  if (!READ_ONLY.has(method)) throw Error(`${method} is not read-only`);
  const res = await fetch(hegotaDevnet0.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = await res.json();
  return body.error ? { error: String(body.error.message).slice(0, 160) } : { result: body.result };
}

const signer = new LeanSphincs(hexToBytes(FIXTURE_SEED));
const pk = toHex(signer.publicKey);
const id = identity(pk);
const to = "0x4523452345234523452345234523452345234523";
const base = { pk, chainId: hegotaDevnet0.chainId, nonce: 0n, active: false, to, value: 10n ** 15n, maxFeePerGas: 2_000_000_007n, priorityFeePerGas: 2_000_000_000n } as const;
const call = (tx: HegotaTx) => ({
  type: "0x6",
  chainId: toHex(tx.chainId),
  nonce: toHex(tx.nonce),
  sender: tx.sender,
  nonceKeys: [],
  maxFee: toHex(tx.maxFee),
  maxPriorityFeePerGas: toHex(tx.priorityFee),
  frames: tx.frames.map((f) => ({ mode: toHex(f.mode), flags: toHex(f.flags), target: f.target, executionGas: toHex(f.execution), stateGas: toHex(f.state), value: toHex(f.value), data: f.data })),
});
const funded = { [id.address]: { balance: toHex(10n ** 18n) } };

const first = signHegota(build(base), signer);
const altered = structuredClone(first);
altered.frames[3].value++;
const cases: Array<[string, HegotaTx, object | undefined]> = [
  ["first-spend, funded by override", first, funded],
  ["first-spend, no override (unfunded)", first, undefined],
  ["unsigned placeholder", build(base), funded],
  ["value altered after signing", altered, funded],
  ["active=true while undeployed", signHegota(build({ ...base, active: true }), signer), funded],
];

const genesis = (await q("eth_getBlockByNumber", ["0x0", false])) as { result?: { hash: Hex } };
const deployerCode = (await q("eth_getCode", [CREATE2_DEPLOYER, "latest"])).result as Hex;
const report: Record<string, unknown> = {
  rpc: hegotaDevnet0.rpc,
  client: (await q("web3_clientVersion", [])).result,
  chainId: (await q("eth_chainId", [])).result,
  chainIdMatches: BigInt((await q("eth_chainId", [])).result as Hex) === hegotaDevnet0.chainId,
  genesisMatches: genesis.result?.hash === hegotaDevnet0.genesis,
  head: ((await q("eth_getBlockByNumber", ["latest", false])) as { result: { number: Hex; baseFeePerGas: Hex } }).result,
  deployer: { code: deployerCode === CREATE2_DEPLOYER_RUNTIME ? "canonical" : deployerCode, codeHash: keccak256(deployerCode), nonce: (await q("eth_getTransactionCount", [CREATE2_DEPLOYER, "latest"])).result },
  account: { address: id.address, code: (await q("eth_getCode", [id.address, "latest"])).result, balance: (await q("eth_getBalance", [id.address, "latest"])).result },
  firstSpendMaxGas: toHex(maxGas(first)),
  simulations: [] as unknown[],
};
for (const [name, tx, override] of cases) {
  const args = override ? [call(tx), "latest", override] : [call(tx), "latest"];
  (report.simulations as unknown[]).push({ name, eth_call: await q("eth_call", args), eth_estimateGas: await q("eth_estimateGas", args) });
}
console.log(JSON.stringify(report, null, 2));
