// Deterministic CREATE2 deploys on Hegotá from the devnet deployer EOA (type-2 txs, gas from eth_estimateGas).
import { readFileSync } from "node:fs";
import { concat, formatEther, getContractAddress, keccak256, parseTransaction, toHex, type Address, type Hex } from "viem";
import {
  ARACHNID_DEPLOYMENT,
  ARACHNID_SIGNER,
  CREATE2_DEPLOYER,
  CREATE2_DEPLOYER_CODE_HASH,
  CREATE2_DEPLOYER_RUNTIME,
  ZERO_SALT,
} from "../../packages/protocol/src/create2.ts";
import { eoa, read, waitReceipt, walletOf } from "./hegota-live.ts";

export { CREATE2_DEPLOYER, ZERO_SALT };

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

export const hasCreate2Deployer = async () => {
  const code = await read<Hex>("eth_getCode", CREATE2_DEPLOYER, "latest");
  return code !== "0x" && keccak256(code) === CREATE2_DEPLOYER_CODE_HASH;
};

/**
 * Present on devnet-0's genesis. On another chain, replays Arachnid's presigned deployment only when nothing can make it
 * burn the signer's single nonce: no code at the address yet, the signer's nonce still 0, and the deployment simulated
 * under its own 100,000 gas limit returns the deployer runtime. The signer is funded with exactly the gas the transaction
 * prices (gas x gas price), no more. Otherwise it throws with what to ask the devnet operators for, and sends nothing.
 */
export async function ensureCreate2Deployer() {
  if (await hasCreate2Deployer()) return "present";
  const deployment = parseTransaction(ARACHNID_DEPLOYMENT);
  const gas = deployment.gas!;
  const cost = gas * deployment.gasPrice!;
  const ask =
    `Every Qrypt contract and account address is CREATE2 through ${CREATE2_DEPLOYER}. Ask the devnet operators to put it in the genesis alloc ` +
    `(code ${CREATE2_DEPLOYER_RUNTIME.slice(0, 18)}…, keccak ${CREATE2_DEPLOYER_CODE_HASH}) or to replay its presigned deployment (signer ${ARACHNID_SIGNER}).`;
  const refuse = (why: string) => Error(`There is no Arachnid CREATE2 deployer at ${CREATE2_DEPLOYER}, and Qrypt did not send its presigned deployment: ${why}. ${ask}`);

  const nonceNow = async () => BigInt(await read("eth_getTransactionCount", ARACHNID_SIGNER, "pending"));
  if ((await read<Hex>("eth_getCode", CREATE2_DEPLOYER, "latest")) !== "0x") throw refuse("other code already sits at that address");
  const nonce = await nonceNow();
  if (nonce !== 0n) throw refuse(`its signer's nonce is ${nonce}, so the presigned transaction can never run here`);
  let simulated: Hex;
  try {
    simulated = await read<Hex>("eth_call", { from: ARACHNID_SIGNER, gas: toHex(gas), data: deployment.data }, "latest");
  } catch (e) {
    throw refuse(`simulated under its ${gas} gas limit it fails (${(e as Error).message.split("\n")[0]}), so it would spend the signer's only nonce for nothing`);
  }
  if (simulated.toLowerCase() !== CREATE2_DEPLOYER_RUNTIME) throw refuse("simulated, it does not return the deployer runtime");

  const balance = BigInt(await read("eth_getBalance", ARACHNID_SIGNER, "latest"));
  if (balance < cost) {
    const hash = await walletOf(eoa("deployer").key).sendTransaction({ to: ARACHNID_SIGNER, value: cost - balance });
    await waitReceipt(hash);
  }
  // Nothing may have taken the nonce while the funding landed.
  if ((await nonceNow()) !== 0n) throw refuse("its signer's nonce moved while it was being funded");
  let hash: Hex;
  try {
    hash = await read<Hex>("eth_sendRawTransaction", ARACHNID_DEPLOYMENT);
  } catch (e) {
    throw refuse(`the node refused it (${(e as Error).message.split("\n")[0]}); the signer keeps its nonce and up to ${formatEther(cost)} ETH`);
  }
  await waitReceipt(hash);
  if (!(await hasCreate2Deployer())) throw Error(`The presigned deployment ${hash} landed but ${CREATE2_DEPLOYER} does not hold the deployer runtime. ${ask}`);
  console.log(`deployed the Arachnid CREATE2 deployer at ${CREATE2_DEPLOYER}`);
  return "deployed";
}
