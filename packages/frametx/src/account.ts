import { concat, getContractAddress, keccak256, pad, type Address, type Hex } from "viem";
import { Mode, frame, type Frame } from "./tx.js";

/** The deterministic CREATE2 deployer (Arachnid's), present on Daisugi. Calldata is `salt || initcode`. */
export const CREATE2_DEPLOYER: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C";

export const create2Address = (salt: Hex, initcode: Hex) => getContractAddress({ opcode: "CREATE2", from: CREATE2_DEPLOYER, salt, bytecode: initcode });

/** A SENDER frame that deploys `initcode` through the CREATE2 deployer. Code deposit is paid from execution gas. */
export const create2Frame = (salt: Hex, initcode: Hex, execution?: bigint): Omit<Frame, "mode"> => {
  const { mode: _mode, ...f } = frame(Mode.SENDER, {
    target: CREATE2_DEPLOYER,
    data: concat([salt, initcode]),
    execution: execution ?? 100_000n + 240n * BigInt((initcode.length - 2) / 2),
  });
  return f;
};

/** `QryptAccount.yul` initcode followed by its constructor arguments: the verifier and the NTT-domain Falcon key. */
export function accountInitcode(accountCode: Hex, verifier: Address, nttPubkey: Hex): Hex {
  if (nttPubkey.length !== 2 + 2 * 1024) throw new Error("expected a 1024-byte NTT-domain Falcon key");
  return concat([accountCode, pad(verifier, { size: 32 }), nttPubkey]);
}

/** Each Falcon key has one account address per (account code, verifier), known before it is deployed. */
export const accountSalt = (nttPubkey: Hex) => keccak256(nttPubkey);

export const accountAddress = (accountCode: Hex, verifier: Address, nttPubkey: Hex) =>
  create2Address(accountSalt(nttPubkey), accountInitcode(accountCode, verifier, nttPubkey));
