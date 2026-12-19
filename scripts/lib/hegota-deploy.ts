// Deterministic CREATE2 deploys on Hegotá from the devnet deployer EOA (type-2 txs, gas from eth_estimateGas).
import { readFileSync } from "node:fs";
import { concat, formatEther, getContractAddress, keccak256, toHex, type Address, type Hex } from "viem";
import { CREATE2_DEPLOYER_ADDRESS, CREATE2_DEPLOYER_CODE_HASH } from "../../packages/protocol/src/networks.ts";
import { eoa, read, waitReceipt, walletOf } from "./hegota-live.ts";

export const CREATE2_DEPLOYER: Address = CREATE2_DEPLOYER_ADDRESS;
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

/**
 * Arachnid's pre-EIP-155 deployment transaction (100 gwei x 100,000 gas, signed with r = s = 0x22..22). Its signer's
 * nonce-0 CREATE2 address is `CREATE2_DEPLOYER`, so it works on any chain that accepts a transaction without a chain id.
 */
const ARACHNID_SIGNER: Address = "0x3fab184622dc19b6109349b94811493bf2a45362";
const ARACHNID_FUNDING = 10n ** 16n;
const ARACHNID_RAW: Hex =
  "0xf8a58085174876e800830186a08080b853604580600e600039806000f350fe7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf31ba02222222222222222222222222222222222222222222222222222222222222222a02222222222222222222222222222222222222222222222222222222222222222";

export const hasCreate2Deployer = async () => {
  const code = await read<Hex>("eth_getCode", CREATE2_DEPLOYER, "latest");
  return code !== "0x" && keccak256(code) === CREATE2_DEPLOYER_CODE_HASH;
};

/** Present on devnet-0's genesis. On another chain, replays the presigned transaction, or throws with what to ask for. */
export async function ensureCreate2Deployer() {
  if (await hasCreate2Deployer()) return "present";
  const deployer = eoa("deployer").account.address;
  try {
    const balance = BigInt(await read("eth_getBalance", ARACHNID_SIGNER, "latest"));
    if (balance < ARACHNID_FUNDING) {
      const hash = await walletOf(eoa("deployer").key).sendTransaction({ to: ARACHNID_SIGNER, value: ARACHNID_FUNDING - balance });
      await waitReceipt(hash);
    }
    const hash = await read<Hex>("eth_sendRawTransaction", ARACHNID_RAW);
    await waitReceipt(hash);
    if (!(await hasCreate2Deployer())) throw Error("the transaction landed but the deployer has the wrong code");
  } catch (e) {
    throw Error(
      `There is no Arachnid CREATE2 deployer at ${CREATE2_DEPLOYER} and its presigned deployment transaction did not work (${(e as Error).message}). ` +
        `Every Qrypt contract and account address is CREATE2 through it. Ask the devnet operators for it in the genesis alloc or an allowance for a transaction without a chain id; ` +
        `${ARACHNID_SIGNER} may hold up to ${formatEther(ARACHNID_FUNDING)} ETH from the funding step, and ${deployer} paid for it.`,
    );
  }
  console.log(`deployed the Arachnid CREATE2 deployer at ${CREATE2_DEPLOYER}`);
  return "deployed";
}
