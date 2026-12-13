// Node benchmark: node_modules/.bin/tsx spikes/first-payment/wasm/scripts/bench-node.ts [keys] [messages]
import { readFileSync } from "node:fs"
import { cpus } from "node:os"
import { runBench, summarize } from "../src/bench-core.ts"

const [keys = 5, messages = 3] = process.argv.slice(2).map(Number)
const bytes = new Uint8Array(readFileSync(new URL("../build/leansphincs.wasm", import.meta.url)))
const samples = await runBench(bytes, keys, messages, s => console.error(s))
console.log(`node ${process.version} ${process.arch} ${cpus()[0].model}`)
for (const line of summarize(samples)) console.log(line)
