import { hexToBytes, bytesToHex, concat, getContractAddress, keccak256, toHex, type Hex } from "viem"
import { CREATE2_DEPLOYER, create2Address } from "@qpay/frametx"
import { falconFromSeed } from "@qpay/falcon"
import { LeanSphincsSigner } from "../lean/src/leansphincs.ts"
import { ntt } from "../nethermind/ntt.ts"
import artifact from "./inline.json" with { type: "json" }

export const chainId = 701563864n
export const genesis = "0x3c3a46744395b7beae03e0f994ec80c46d1b8d7646aced7e7b0501dcded7765d"
export const factory = "0x605c0b9e96313679805def28e5cbdf11bc6d7579" as const
export const impl = "0x80983a0815bd01709e14515bd02c58db48af184d"
export const salt = toHex(0, { size: 32 })
export const profiles = ["lean", "falcon"] as const
export type Profile = (typeof profiles)[number]
export function wallet(profile: Profile, seed: Uint8Array) {
  if (seed.length !== 32) throw Error("Bad seed length")
  if (profile === "lean") {
    const signer = new LeanSphincsSigner(seed)
    const pk = bytesToHex(signer.publicKey)
    const runtime = concat(["0x363d3d373d3d3d363d73", impl, "0x5af43d82803e903d91602b57fd5bf3", pk])
    const bytecode = concat(["0x3d604d80600a3d3981f3", runtime])
    const address = getContractAddress({ opcode: "CREATE2", from: factory, salt, bytecode })
    return { profile, address, runtime, pk, bytecode, signer, factory, salt }
  }
  if (profile !== "falcon") throw Error("Unknown profile")
  const code = artifact.bytecode as Hex
  if (
    keccak256(code) !== "0x74f8f8d09323c9155005a977a306fdcd46cf63982a0b8d06bd9d4428c985dab3" ||
    keccak256(artifact.deployedBytecode as Hex) !==
      "0xdc36e1e37d624de4407e013a3d4cb16bb6cabd84144ff9dd825e3aeb174cc7d3"
  )
    throw Error("Artifact drift")
  const signer = falconFromSeed(seed)
  const pk = ntt(signer.publicKeyCoeffs)
  const commitment = keccak256(pk)
  const bytecode = concat([code, commitment])
  const runtime = concat([artifact.deployedBytecode as Hex, commitment])
  return {
    profile,
    address: create2Address(commitment, bytecode),
    runtime,
    pk,
    bytecode,
    signer,
    factory: CREATE2_DEPLOYER,
    salt: commitment,
  }
}
export type Wallet = ReturnType<typeof wallet>
export function identity(w: Wallet) {
  return {
    version: 1,
    genesis,
    chain: Number(chainId),
    profile: w.profile,
    address: w.address,
    factory: w.factory,
    salt: w.salt,
    initHash: keccak256(w.bytecode),
    runtimeHash: keccak256(w.runtime),
  }
}
export async function seal(profile: Profile, key: CryptoKey) {
  const seed = crypto.getRandomValues(new Uint8Array(32))
  const meta = identity(wallet(profile, seed))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(JSON.stringify(meta)) },
    key,
    seed,
  )
  return { meta, iv: bytesToHex(iv), data: bytesToHex(new Uint8Array(data)) }
}
export async function restore(file: Awaited<ReturnType<typeof seal>>, key: CryptoKey) {
  const meta = JSON.stringify(file.meta)
  const seed = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(hexToBytes(file.iv)), additionalData: new TextEncoder().encode(meta) },
    key,
    new Uint8Array(hexToBytes(file.data)),
  )
  const w = wallet(file.meta.profile, new Uint8Array(seed))
  if (JSON.stringify(identity(w)) !== meta) throw Error("Backup mismatch")
  return w
}
