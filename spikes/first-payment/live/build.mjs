import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { keccak256 } from "viem"
const variant = "inline"
const source = readFileSync(new URL("../falcon/yul/CompactFalconAccount.yul", import.meta.url), "utf8")
  .replaceAll("__VERIFIER__", "0x1a6b5134731c8412c47ac88eff29a9937a9c269a")
  .replace(
    "__LOAD_INITIAL_COMMITMENT__",
    variant === "inline"
      ? "codecopy(0x920, sub(codesize(),32), 32)"
      : "extcodecopy(address(), 0x920, sub(extcodesize(address()), 32), 32)",
  )
const solc = process.env.SOLC || "solc"
assert.match(execFileSync(solc, ["--version"], { encoding: "utf8" }), /Version: 0\.8\.30\+/)
const output = JSON.parse(
  execFileSync(solc, ["--standard-json"], {
    encoding: "utf8",
    input: JSON.stringify({
      language: "Yul",
      sources: { "acc.yul": { content: source } },
      settings: {
        optimizer: { enabled: true, runs: 1 },
        evmVersion: "cancun",
        outputSelection: { "*": { "*": ["evm.bytecode.object", "evm.deployedBytecode.object"] } },
      },
    }),
  }),
)
assert(output.contracts, JSON.stringify(output.errors))
const evm = output.contracts["acc.yul"].QryptCompactFalconAccount.evm
const build = { bytecode: `0x${evm.bytecode.object}`, deployedBytecode: `0x${evm.deployedBytecode.object}` }
assert.equal(keccak256(build.bytecode), "0x74f8f8d09323c9155005a977a306fdcd46cf63982a0b8d06bd9d4428c985dab3")
console.log(JSON.stringify(build))
