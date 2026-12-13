// WASM-only tail check: one public test key, many messages, each signature verified by the TypeScript verifier.
// Reports wall time and the process's CPU time per signature, so scheduler stalls from other load show up as wall > CPU.
// node_modules/.bin/tsx spikes/first-payment/wasm/scripts/soak.ts [messages]
import { readFileSync } from "node:fs"
import { loadavg } from "node:os"
import { keccak256, toBytes } from "viem"
import { SIG_LAYOUT, verify } from "../../lean/src/leansphincs.ts"
import { WasmLeanSphincsSigner } from "../src/wasm-signer.ts"

const count = Number(process.argv[2] ?? 200)
const module = new WebAssembly.Module(readFileSync(new URL("../build/leansphincs.wasm", import.meta.url)))
const digest = (text: string) => toBytes(keccak256(toBytes(text)))
const signer = new WasmLeanSphincsSigner(module, digest("wasm soak public test key"))
signer.sign(digest("wasm soak warmup"))
const rows: { wall: number; cpu: number; attempts: number }[] = []
for (let i = 0; i < count; i++) {
  const message = digest(`wasm soak message ${i}`)
  const cpu0 = process.cpuUsage()
  const start = performance.now()
  const sig = signer.sign(message)
  const wall = performance.now() - start
  const cpu = process.cpuUsage(cpu0)
  const view = new DataView(sig.buffer)
  const attempts = [SIG_LAYOUT.bottom, SIG_LAYOUT.middle, SIG_LAYOUT.top].reduce((n, at) => n + view.getUint32(at) + 1, 0)
  rows.push({ wall, cpu: (cpu.user + cpu.system) / 1000, attempts })
  if (verify(signer.publicKey, message, sig) !== true) throw new Error(`verify failed at ${i}`)
}
const dist = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1)
  return `min ${q(0)} median ${q(0.5)} p90 ${q(0.9)} p99 ${q(0.99)} max ${q(1)}`
}
console.log(`node ${process.version} n=${count} load average at end ${loadavg().map(l => l.toFixed(1)).join(" ")}`)
console.log(`wasm warm sign wall ms ${dist(rows.map(r => r.wall))}`)
console.log(`wasm warm sign cpu ms  ${dist(rows.map(r => r.cpu))}`)
const slow = [...rows].sort((a, b) => b.wall - a.wall).slice(0, 5)
console.log(`slowest by wall (wall/cpu ms, attempts): ${slow.map(r => `${r.wall.toFixed(0)}/${r.cpu.toFixed(0)} ${r.attempts}`).join(", ")}`)
console.log(`all ${count} signatures verified`)
