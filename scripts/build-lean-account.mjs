// Deterministic Daisugi account template. Changing this hash changes every undeployed address.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import assert from "node:assert/strict";
import { keccak256, toHex } from "viem";

const solc =
  process.env.SOLC ||
  [".svm", "Library/Application Support/svm"]
    .map((dir) => homedir() + "/" + dir + "/0.8.30/solc-0.8.30")
    .find((p) => existsSync(p)) ||
  "solc";
assert.match(execFileSync(solc, ["--version"], { encoding: "utf8" }), /Version: 0\.8\.30\+/);
const verifier = "0x6965c62ad830067492f1b5528aaef376a4ac4f76";
const tag = keccak256(toHex("QryptLeanAccount.isValidSignature.v1"));
const content = readFileSync(new URL("../spikes/first-payment/custom/LeanAccount.yul", import.meta.url), "utf8")
  .replaceAll("__VERIFIER__", verifier)
  .replaceAll("__ERC1271_TAG__", tag);
const input = {
  language: "Yul",
  sources: { "acc.yul": { content } },
  settings: {
    optimizer: { enabled: true, runs: 1 },
    evmVersion: "cancun",
    outputSelection: { "*": { "*": ["evm.bytecode.object", "evm.deployedBytecode.object"] } },
  },
};
const result = JSON.parse(execFileSync(solc, ["--standard-json"], { input: JSON.stringify(input), encoding: "utf8" }));
assert(result.contracts, JSON.stringify(result.errors));
const evm = result.contracts["acc.yul"].QryptLeanAccount.evm;
const init = "0x" + evm.bytecode.object;
assert.equal(keccak256(init), "0x3bcef2998c0ebda70119e086b7e8035b98a938431aeda5c39bcec74e3ebac569");
const artifact = { init, runtime: "0x" + evm.deployedBytecode.object, verifier, tag };
writeFileSync(new URL("../app/src/lib/lean/account.json", import.meta.url), JSON.stringify(artifact, null, 2) + "\n");
