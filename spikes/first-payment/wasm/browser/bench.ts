// Chromium entry, bundled by scripts/build.mjs with the module inlined.
import wasmBytes from "../build/leansphincs.wasm"
import { runBench, summarize } from "../src/bench-core.ts"

declare global { interface Window { leanBench(keys: number, messages: number): Promise<string[]> } }
window.leanBench = async (keys, messages) =>
  [`${navigator.userAgent}`, ...summarize(await runBench(wasmBytes, keys, messages, s => console.log(s)))]
