// Public local-only test key material. No RPC, funds, or credentials required.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { hexToBytes, keccak256, toHex, type Address, type Hex } from "viem"
import { falconFromSeed } from "@qpay/falcon"

import { ntt } from "./ntt.ts"
export { ntt }

function read(path: string) {
  return JSON.parse(readFileSync(new URL("../../../" + path, import.meta.url), "utf8"))
}

export const legacy = read("deployments/701563864.json")
export const verifier: Hex = (process.env.QRYPT_VERIFIER_ARTIFACT
  ? JSON.parse(readFileSync(process.env.QRYPT_VERIFIER_ARTIFACT, "utf8"))
  : read("contracts/falcon/out/QryptFalconVerifier.sol/QryptFalconVerifier.json")).deployedBytecode.object
export const chainId = 31337n
export const recipient: Address = "0x4523452345234523452345234523452345234523"
export const amount = 10_000_000_000_000_000n
export const key = (label = "qrypt-local-control-only") => falconFromSeed(hexToBytes(keccak256(toHex(label))))
export const publicKey = ntt(key().publicKeyCoeffs)
export const deployerRuntime = "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3"
assert.equal(keccak256(verifier), "0x82466807fbbe2e036f1410eca05694861975933322fb30a0150a17071a6afcf0")
