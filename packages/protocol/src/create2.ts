// Arachnid's deterministic CREATE2 deployer: one definition for the protocol package, the API and the scripts.
// Browser-safe constants only.
import { toHex, type Address, type Hex } from "viem";

/** The deployer's address, the same on every chain whose operators placed it or accepted its presigned deployment. */
export const CREATE2_DEPLOYER: Address = "0x4e59b44847b379578588920ca78fbf26c0b4956c";
/** Its runtime: `salt ‖ initcode` in, CREATE2, the new address out. */
export const CREATE2_DEPLOYER_RUNTIME: Hex =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
/** `keccak256(CREATE2_DEPLOYER_RUNTIME)`. */
export const CREATE2_DEPLOYER_CODE_HASH: Hex = "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989";
/** The salt of every Qrypt CREATE2 address. */
export const ZERO_SALT: Hex = toHex(0, { size: 32 });

/**
 * Arachnid's pre-EIP-155 deployment transaction (100 gwei x 100,000 gas, signed with r = s = 0x22..22). Its signer's
 * nonce-0 CREATE address is `CREATE2_DEPLOYER`, so it works on any chain that accepts a transaction without a chain id,
 * once, ever: if it lands and fails, the signer's only nonce is spent and the deployer can never exist on that chain.
 */
export const ARACHNID_SIGNER: Address = "0x3fab184622dc19b6109349b94811493bf2a45362";
export const ARACHNID_DEPLOYMENT: Hex =
  "0xf8a58085174876e800830186a08080b853604580600e600039806000f350fe7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf31ba02222222222222222222222222222222222222222222222222222222222222222a02222222222222222222222222222222222222222222222222222222222222222";
