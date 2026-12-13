// Microbenchmark only. Public test keys, no RPC. Use the same message for both signers per trial.
import assert from "node:assert/strict"
import { cpus } from "node:os"
import { falconFromSeed } from "@qpay/falcon"
import { hexToBytes, keccak256, toHex } from "viem"
import { LeanSphincsSigner, SIG_SIZE, verify } from "./lean/src/leansphincs.ts"
import { ntt } from "./nethermind/ntt.ts"

const samples = { falconSetup: [] as number[], falconSign: [] as number[], leanSetup: [] as number[], leanSign: [] as number[] }
function measure<T>(series: number[], i: number, operation: () => T) {
  const start = performance.now()
  const result = operation()
  if (i > 0) series.push(performance.now() - start)
  return result
}
const digest = (text: string) => hexToBytes(keccak256(toHex(text)))
for (let i = 0; i <= 5; i++) {
  const message = digest("test-only payment " + i)
  const falconSeed = digest("sample Falcon key " + i)
  const leanSeed = digest("sample lean key " + i)
  const falcon = measure(samples.falconSetup, i, () => {
    const signer = falconFromSeed(falconSeed)
    ntt(signer.publicKeyCoeffs)
    return signer
  })
  const falconSignature = measure(samples.falconSign, i, () => falcon.sign(message))
  assert.equal(falconSignature.length, 1064)
  const lean = measure(samples.leanSetup, i, () => new LeanSphincsSigner(leanSeed))
  const leanSignature = measure(samples.leanSign, i, () => lean.sign(message))
  assert.equal(leanSignature.length, SIG_SIZE)
  assert.equal(verify(lean.publicKey, message, leanSignature), true)
}
console.log(cpus()[0].model, process.version, process.arch)
for (const [name, times] of Object.entries(samples)) {
  const sorted = [...times].sort((a, b) => a - b)
  console.log(name, "median ms", sorted[2].toFixed(1), "trials ms", times.map(t => t.toFixed(1)).join(", "))
}
