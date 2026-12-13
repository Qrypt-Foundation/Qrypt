// Compiles src/leansphincs.c to build/leansphincs.wasm with the pinned YoWASP Clang in $LEAN_WASM_TOOLCHAIN,
// and bundles the browser benchmark with the pinned esbuild. Prints the module's SHA-256.
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const toolchain = process.env.LEAN_WASM_TOOLCHAIN
if (!toolchain) throw new Error("Set LEAN_WASM_TOOLCHAIN to the directory printed by scripts/toolchain.sh")
const root = fileURLToPath(new URL("..", import.meta.url))
const { commands } = await import(pathToFileURL(join(toolchain, "node_modules/@yowasp/clang/gen/bundle.js")).href)

export const CFLAGS = ["--target=wasm32", "-O3", "-std=c11", "-ffreestanding", "-fno-builtin-memcpy", "-Wall", "-Wextra", "-Werror"]
export const LDFLAGS = ["-nostdlib", "-Wl,--no-entry", "-Wl,--strip-all", "-Wl,-z,stack-size=65536", "-Wl,--initial-memory=262144"]
const source = readFileSync(join(root, "src/leansphincs.c"))
const out = await commands.clang([...CFLAGS, ...LDFLAGS, "leansphincs.c", "-o", "leansphincs.wasm"], { "leansphincs.c": source })
const wasm = out["leansphincs.wasm"]
mkdirSync(join(root, "build"), { recursive: true })
writeFileSync(join(root, "build/leansphincs.wasm"), wasm)
console.log("build/leansphincs.wasm", wasm.length, "bytes sha256", createHash("sha256").update(wasm).digest("hex"))

const esbuild = createRequire(join(toolchain, "package.json"))("esbuild")
await esbuild.build({
  entryPoints: [join(root, "browser/bench.ts")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  outfile: join(root, "build/browser-bench.js"),
  nodePaths: [join(root, "../../../node_modules")],
  loader: { ".wasm": "binary" },
  logLevel: "warning",
})
console.log("build/browser-bench.js")
