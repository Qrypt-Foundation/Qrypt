// Byte equivalence of the WASM signer with the pinned EthLib vectors and with the sibling TypeScript signer.
// Public test seeds only. Reads ../../lean (vectors and source) without modifying it.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { keccak256, toBytes } from "viem"
import { LeanSphincsSigner, verify } from "../../lean/src/leansphincs.ts"
import { WasmLeanSphincsSigner } from "../src/wasm-signer.ts"

const module = new WebAssembly.Module(readFileSync(new URL("../build/leansphincs.wasm", import.meta.url)))
const vectors = new URL("../../lean/vectors/ethlib/", import.meta.url)
const manifest = readFileSync(new URL("SHA256SUMS", vectors), "utf8")
const cases = [...manifest.matchAll(/^([a-f0-9]{64})  ((key_gen|sign)\/[a-z0-9_]+\/data\.yaml)$/gm)]
assert.equal(cases.length, 9)

for (const [, digest, path] of cases) {
  test(`EthLib ${path.split("/").slice(0, 2).join("/")}`, () => {
    const yaml = readFileSync(new URL(path, vectors), "utf8")
    assert.equal(createHash("sha256").update(yaml).digest("hex"), digest)
    const bytes = (field: string) => {
      const match = yaml.match(new RegExp(`^ *${field}: '0x([0-9a-f]*)'$`, "m"))
      assert(match, `Missing ${field}`)
      return Uint8Array.from(Buffer.from(match[1], "hex"))
    }
    const expected = yaml.match(/^output: (.+)$/m)![1]
    const run = () => {
      const signer = new WasmLeanSphincsSigner(module, bytes("seed"))
      return path.startsWith("key_gen/") ? signer.publicKey : signer.sign(bytes("message"))
    }
    if (expected === "null") assert.throws(run, RangeError)
    else assert.deepEqual(run(), bytes("output"))
  })
}

// Same seeds and messages through both implementations; one key signs several messages so state reuse is covered.
const digest = (text: string) => toBytes(keccak256(toBytes(text)))
for (let i = 0; i < 2; i++) {
  test(`JS and WASM agree, public test key ${i}`, () => {
    const seed = digest(`wasm equivalence test key ${i}`)
    const js = new LeanSphincsSigner(seed)
    const wasm = new WasmLeanSphincsSigner(module, seed)
    assert.deepEqual(wasm.publicKey, js.publicKey)
    for (let j = 0; j < 3; j++) {
      const message = digest(`wasm equivalence message ${i}.${j}`)
      const sig = wasm.sign(message)
      assert.deepEqual(sig, js.sign(message))
      assert.equal(verify(wasm.publicKey, message, sig), true)
    }
  })
}
