// Shared by the Node and Chromium benchmarks. Public test seeds, no network.
// Each key: setup, then `messages` signatures. Both implementations get the same seed and messages,
// and every signature pair must be byte-identical. Key 0 is a warmup and is not recorded.
import { keccak256, toBytes } from "viem"
import { LeanSphincsSigner, SIG_LAYOUT, verify } from "../../lean/src/leansphincs.ts"
import { WasmLeanSphincsSigner } from "./wasm-signer.ts"

export interface Samples {
  compile: number
  instantiate: number
  jsSetup: number[]
  jsSign: number[]
  wasmSetup: number[]
  wasmSign: number[]
  /** WOTS+C encode attempts per recorded signature (sum over the three layers of counter + 1). */
  attempts: number[]
  pairs: number
  /** Key 0, the first calls after compile: includes V8's tier-up from baseline to optimized code. */
  firstWasmSetup: number
  firstWasmSign: number
}

const digest = (text: string) => toBytes(keccak256(toBytes(text)))
const now = () => performance.now()
function time<T>(series: number[] | null, op: () => T): T {
  const start = now()
  const result = op()
  series?.push(now() - start)
  return result
}

export async function runBench(wasmBytes: Uint8Array<ArrayBuffer>, keys: number, messages: number, log: (s: string) => void = () => {}): Promise<Samples> {
  let start = now()
  const module = await WebAssembly.compile(wasmBytes)
  const compile = now() - start
  start = now()
  new WebAssembly.Instance(module, {})
  const instantiate = now() - start
  const s: Samples = { compile, instantiate, jsSetup: [], jsSign: [], wasmSetup: [], wasmSign: [], attempts: [], pairs: 0, firstWasmSetup: 0, firstWasmSign: 0 }
  for (let k = 0; k <= keys; k++) {
    const record = k > 0
    const seed = digest(`wasm benchmark public test key ${k}`)
    start = now()
    const wasm = time(record ? s.wasmSetup : null, () => new WasmLeanSphincsSigner(module, seed))
    if (!record) s.firstWasmSetup = now() - start
    const js = time(record ? s.jsSetup : null, () => new LeanSphincsSigner(seed))
    if (!equal(wasm.publicKey, js.publicKey)) throw new Error(`public key mismatch, key ${k}`)
    for (let m = 0; m < messages; m++) {
      const message = digest(`wasm benchmark message ${k}.${m}`)
      start = now()
      const ws = time(record ? s.wasmSign : null, () => wasm.sign(message))
      if (!record && m === 0) s.firstWasmSign = now() - start
      const jss = time(record ? s.jsSign : null, () => js.sign(message))
      if (!equal(ws, jss)) throw new Error(`signature mismatch, key ${k} message ${m}`)
      if (verify(wasm.publicKey, message, ws) !== true) throw new Error(`verify failed, key ${k} message ${m}`)
      s.pairs++
      if (record) s.attempts.push(encodeAttempts(ws))
    }
    log(`key ${k}${record ? "" : " (warmup)"} done`)
  }
  return s
}

const encodeAttempts = (sig: Uint8Array) => {
  const view = new DataView(sig.buffer, sig.byteOffset)
  return [SIG_LAYOUT.bottom, SIG_LAYOUT.middle, SIG_LAYOUT.top].reduce((n, at) => n + view.getUint32(at) + 1, 0)
}

const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

export function summarize(s: Samples): string[] {
  const stat = (xs: number[]) => {
    const sorted = [...xs].sort((a, b) => a - b)
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
    return `median ${q(0.5).toFixed(1)} min ${sorted[0].toFixed(1)} p90 ${q(0.9).toFixed(1)} max ${sorted[sorted.length - 1].toFixed(1)} n=${xs.length}`
  }
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  return [
    `wasm compile ms ${s.compile.toFixed(2)} (once per page/process)`,
    `wasm instantiate ms ${s.instantiate.toFixed(2)} (once per key)`,
    `wasm first setup ms ${s.firstWasmSetup.toFixed(1)}, first sign ms ${s.firstWasmSign.toFixed(1)} (warmup key, not in the rows below)`,
    `js setup ms   ${stat(s.jsSetup)}`,
    `wasm setup ms ${stat(s.wasmSetup)}`,
    `js sign ms    ${stat(s.jsSign)}`,
    `wasm sign ms  ${stat(s.wasmSign)}`,
    `speedup setup x${(med(s.jsSetup) / med(s.wasmSetup)).toFixed(1)} sign x${(med(s.jsSign) / med(s.wasmSign)).toFixed(1)}`,
    `wots+c encode attempts per signature ${stat(s.attempts).replace(/\.0/g, "")}`,
    `slowest wasm sign ${Math.max(...s.wasmSign).toFixed(1)} ms had ${s.attempts[s.wasmSign.indexOf(Math.max(...s.wasmSign))]} attempts`,
    `${s.pairs} signature pairs (warmup included) byte-identical and verified by the TypeScript verifier`,
  ]
}
