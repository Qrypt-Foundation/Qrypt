// Probe 2: can an EOA deploy Uniswap v4's PoolManager (about 24 KB) through the CREATE2 deployer on Hegotá?
import { readFileSync } from "node:fs";
import { concat, encodeAbiParameters, getContractAddress, keccak256, toHex, type Hex } from "viem";
import { eoa, read, walletOf, waitReceipt } from "../../scripts/lib/hegota-live.ts";

const art = JSON.parse(readFileSync("node_modules/@uniswap/v4-core/out/PoolManager.sol/PoolManager.json", "utf8"));
const bytecode = (typeof art.bytecode === "string" ? art.bytecode : art.bytecode.object) as Hex;
const owner = eoa("deployer").account.address;
const initcode = concat([bytecode, encodeAbiParameters([{ type: "address" }], [owner])]);
const salt = toHex(0, { size: 32 });
const deployer = "0x4e59b44847b379578588920ca78fbf26c0b4956c" as const;
const address = getContractAddress({ opcode: "CREATE2", from: deployer, salt, bytecode: initcode });
console.log("initcode bytes", (initcode.length - 2) / 2, "target", address);
if ((await read("eth_getCode", address, "latest")) !== "0x") { console.log("already deployed"); process.exit(0); }
const data = concat([salt, initcode]);
for (const p of [{ to: deployer, data }]) {
  const est = await read("eth_estimateGas", { from: owner, ...p }).catch((e: Error) => "ERR " + e.message.split("\n")[0]);
  console.log("estimateGas", typeof est === "string" && est.startsWith("0x") ? Number(est) : est);
}
const w = walletOf(eoa("deployer").key);
const hash = await w.sendTransaction({ to: deployer, data, gas: 42_000_000n });
const r = await waitReceipt(hash);
const code = await read("eth_getCode", address, "latest");
console.log("deploy", hash, "block", Number(r.blockNumber), "status", r.status, "gasUsed", Number(r.gasUsed), "code bytes", (code.length - 2) / 2, "codehash", keccak256(code).slice(0, 12));
