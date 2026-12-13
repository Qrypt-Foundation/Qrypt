// Recreate the deterministic Qrypt account case and compare its exact proofs to WASM.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { decodeTx, sigHash } from "@qpay/frametx"
import { decodeFunctionData, encodeAbiParameters, hexToBytes, keccak256, parseAbi, toHex, type Hex } from "viem"
import { verify } from "../../lean/src/leansphincs.ts"
import { WasmLeanSphincsSigner } from "../src/wasm-signer.ts"

const root = fileURLToPath(new URL("../../", import.meta.url))
const sample = JSON.parse(
  execFileSync(process.execPath, ["--import", "tsx", "custom/generate.ts", "nethermind/historical.json"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  }),
)
const compiled = new WebAssembly.Module(readFileSync(new URL("../build/leansphincs.wasm", import.meta.url)))
const key = (which: string) =>
  new WasmLeanSphincsSigner(compiled, hexToBytes(keccak256(toHex("qrypt-custom-lean-" + which + "-test-only"))))
const old = key("old"),
  next = key("new")
assert.equal(toHex(old.publicKey), sample.account.oldKey)
assert.equal(toHex(next.publicKey), sample.account.newKey)
function compare(signer: WasmLeanSphincsSigner, digest: Hex, expected: Hex) {
  const message = hexToBytes(digest)
  const signature = signer.sign(message)
  assert.equal(verify(signer.publicKey, message, signature), true)
  assert.equal(toHex(signature), expected)
}
for (const suffix of ["first", "repeat", "rotation", "new-key"]) {
  const step = sample.steps.find((s: { name: string }) => s.name === "custom-" + suffix)
  const tx = decodeTx(step.raw)
  assert.equal(tx.sender, sample.sender)
  compare(suffix === "new-key" ? next : old, sigHash(tx), tx.signatures[0].signature)
}
const abi = parseAbi(["function isValidSignature(bytes32,bytes) returns (bytes4)"])
for (const [signer, data] of [
  [old, sample.oldProof],
  [next, sample.newProof],
] as const) {
  const {
    args: [message, proof],
  } = decodeFunctionData({ abi, data })
  const digest = keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }],
      [sample.account.erc1271Tag, BigInt(sample.chain), sample.sender, message],
    ),
  )
  compare(signer, digest, proof)
}
console.log("WASM matches both keys, four frame signatures and two account-bound ERC-1271 proofs")
