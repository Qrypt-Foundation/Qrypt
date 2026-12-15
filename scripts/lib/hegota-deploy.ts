// Deterministic CREATE2 deploys on Hegotá from the devnet deployer EOA (type-2 txs, gas from eth_estimateGas).
import { readFileSync } from "node:fs";
import { concat, getContractAddress, toHex, type Address, type Hex } from "viem";
import { eoa, read, waitReceipt, walletOf } from "./hegota-live.ts";

export const CREATE2_DEPLOYER: Address = "0x4e59b44847b379578588920ca78fbf26c0b4956c";
export const ZERO_SALT = toHex(0, { size: 32 });

export function forgeBytecode(root: string, file: string, name = file.replace(/\.(sol|yul)$/, "")): Hex {
  const json = JSON.parse(readFileSync(`${root}/out/${file}/${name}.json`, "utf8"));
  return (typeof json.bytecode === "string" ? json.bytecode : json.bytecode.object) as Hex;
}

/** CREATE2 `initcode` with `salt` unless code is already there. Returns the address. */
export async function place(initcode: Hex, salt: Hex = ZERO_SALT, label = "contract"): Promise<Address> {
  const address = getContractAddress({ opcode: "CREATE2", from: CREATE2_DEPLOYER, salt, bytecode: initcode });
  if ((await read("eth_getCode", address, "latest")) !== "0x") return address;
  const from = eoa("deployer").account.address;
  const data = concat([salt, initcode]);
  // eth_estimateGas through the deployer gives up on large initcode (state gas counts toward the limit), so fall back
  // to code bytes x 1,530 state gas plus headroom.
  const fallback = 2_000_000n + BigInt((initcode.length - 2) / 2) * 1_700n;
  const est = await read("eth_estimateGas", { from, to: CREATE2_DEPLOYER, data }).then(BigInt, () => fallback);
  const gas = (est * 12n) / 10n > fallback ? (est * 12n) / 10n : fallback;
  const hash = await walletOf(eoa("deployer").key).sendTransaction({ to: CREATE2_DEPLOYER, data, gas });
  const r = await waitReceipt(hash);
  if (Number(r.status) !== 1 || (await read("eth_getCode", address, "latest")) === "0x")
    throw Error(`${label} deploy failed in ${hash}`);
  console.log(`deployed ${label} ${address} block ${Number(r.blockNumber)} gas ${Number(r.gasUsed)}`);
  return address;
}

/** A plain type-2 call from the deployer EOA. Gas is eth_estimateGas plus 30%, or `fallbackGas` if the node cannot estimate. */
export async function call(to: Address, data: Hex, label: string, { value = 0n, fallbackGas = 3_000_000n } = {}) {
  const from = eoa("deployer").account.address;
  const est = await read("eth_estimateGas", { from, to, data, value: toHex(value) }).then(BigInt, () => fallbackGas);
  const gas = (est * 13n) / 10n > fallbackGas ? (est * 13n) / 10n : fallbackGas;
  const hash = await walletOf(eoa("deployer").key).sendTransaction({ to, data, value, gas });
  const r = await waitReceipt(hash);
  if (Number(r.status) !== 1) throw Error(`${label} reverted in ${hash}`);
  console.log(`sent ${label} block ${Number(r.blockNumber)} gas ${Number(r.gasUsed)} ${hash}`);
  return r;
}
