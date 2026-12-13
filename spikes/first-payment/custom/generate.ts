// Experimental custom leanSPHINCS account: first spend, ERC-1271 and self-only key rotation.
// Usage: tsx custom/generate.ts nethermind/historical.json > custom.json   (QRYPT_CASE for QryptFirstPayment.cs)
// Historical input supplies only the pinned verifier code. Keys are public, deterministic test material.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { bytesToHex, concat, encodeAbiParameters, encodeFunctionData, hexToBytes, keccak256, parseAbi, toHex, type Hex } from "viem"
import { create2Address, create2Frame, CREATE2_DEPLOYER, encodeTx, Flag, frame, Mode, Scheme, sigHash, withMaxFee, type FrameTx } from "@qpay/frametx"
import { LeanSphincsSigner, SIG_LAYOUT, SIG_SIZE, verify } from "../lean/src/leansphincs.ts"
import { lifecycle } from "../nethermind/lifecycle.ts"

const { contracts: historical } = JSON.parse(readFileSync(process.argv[2], "utf8")) as { contracts: Record<string, Hex> }
const verifierAddress = "0x6965c62ad830067492f1b5528aaef376a4ac4f76"
const verifierCode = historical[verifierAddress]
assert.equal(keccak256(verifierCode), "0xcb1899cf8beccc7a966a04de3bdff0f24a4b32d6368fcfbb8c4d139b10b17aa9")
const deployerRuntime: Hex = "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3"
assert.equal(keccak256(deployerRuntime), "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989")
const chainId = 31337n
const recipient = "0x4523452345234523452345234523452345234523"
const amount = 10_000_000_000_000_000n
const tag = keccak256(toHex("QryptLeanAccount.isValidSignature.v1"))

function compiler() {
  if (process.env.SOLC) return process.env.SOLC
  for (const path of [`${homedir()}/.svm/0.8.30/solc-0.8.30`, `${homedir()}/Library/Application Support/svm/0.8.30/solc-0.8.30`])
    if (existsSync(path)) return path
  return "solc"
}
const solc = compiler()
assert.match(execFileSync(solc, ["--version"], { encoding: "utf8" }), /Version: 0\.8\.30\+/)
const source = readFileSync(new URL("LeanAccount.yul", import.meta.url), "utf8")
  .replaceAll("__VERIFIER__", verifierAddress)
  .replaceAll("__ERC1271_TAG__", tag)
const output = JSON.parse(execFileSync(solc, ["--standard-json"], {
  encoding: "utf8",
  input: JSON.stringify({
    language: "Yul", sources: { "acc.yul": { content: source } },
    settings: { optimizer: { enabled: true, runs: 1 }, evmVersion: "cancun",
      outputSelection: { "*": { "*": ["evm.bytecode.object", "evm.deployedBytecode.object"] } } },
  }),
}))
assert(output.contracts, JSON.stringify(output.errors))
const evm = output.contracts["acc.yul"].QryptLeanAccount.evm
const initcode = `0x${evm.bytecode.object}` as Hex
const deployed = `0x${evm.deployedBytecode.object}` as Hex
// Changing the template, tag, verifier or compiler settings moves every address. Update deliberately.
assert.equal(keccak256(initcode), "0x3bcef2998c0ebda70119e086b7e8035b98a938431aeda5c39bcec74e3ebac569")

const salt = toHex(0, { size: 32 })
const accountInit = (pk: Hex) => concat([initcode, pk])
const signer = (label: string) => new LeanSphincsSigner(hexToBytes(keccak256(toHex(label))))
const oldKey = signer("qrypt-custom-lean-old-test-only")
const newKey = signer("qrypt-custom-lean-new-test-only")
const oldPk = bytesToHex(oldKey.publicKey)
const newPk = bytesToHex(newKey.publicKey)
const sender = create2Address(salt, accountInit(oldPk))
const runtime = concat([deployed, oldPk])

const runtimeBytes = BigInt((runtime.length - 2) / 2)
// CREATE2 deployer overhead and initcode hashing, plus the 200 gas per byte code deposit.
const createGas = 50_000n + 200n * runtimeBytes
const verifyGas = 120_000n
const accountAbi = parseAbi(["function rotateKey(bytes32)", "function isValidSignature(bytes32,bytes) returns (bytes4)"])

function signed(nonce: bigint, key = oldKey, rotate = false): FrameTx {
  const create = create2Frame(salt, accountInit(oldPk), createGas)
  const tx = withMaxFee({
    sender, chainId, nonceKeys: [], nonce,
    fees: { maxFee: 0n, maxPriorityFeePerGas: 1_000_000n },
    signatures: [{ scheme: Scheme.ARBITRARY, signer: null, msg: null, signature: toHex(new Uint8Array(SIG_SIZE)) }],
    frames: [
      ...(nonce === 0n ? [{ ...create, mode: Mode.DEFAULT }] : []),
      frame(Mode.VERIFY, { flags: Flag.EXECUTION_AND_PAYMENT, target: null, execution: verifyGas }),
      rotate
        ? frame(Mode.SENDER, { target: sender, execution: 80_000n, data: encodeFunctionData({ abi: accountAbi, functionName: "rotateKey", args: [newPk] }) })
        : frame(Mode.SENDER, { target: recipient, value: amount, execution: 80_000n }),
    ],
  }, 20_000_000n)
  const message = hexToBytes(sigHash(tx))
  const signature = key.sign(message)
  assert.equal(verify(key.publicKey, message, signature), true)
  tx.signatures[0].signature = bytesToHex(signature)
  return tx
}

const contracts: Record<string, Hex> = { [CREATE2_DEPLOYER]: deployerRuntime, [verifierAddress]: verifierCode }
const first = signed(0n)
const scenario = await lifecycle("custom", contracts, runtime, first, signed(2n), signed(1n))
const amountText = amount.toString()

// Rejections at the first spend: another valid key, then single-bit tampering in every signature section.
const digest = hexToBytes(sigHash(first))
const wrong = newKey.sign(digest)
assert.equal(verify(newKey.publicKey, digest, wrong), true)
const original = hexToBytes(first.signatures[0].signature)
const mutations: [string, Uint8Array][] = [["wrong-key", wrong], ["short", original.slice(0, SIG_SIZE - 1)]]
const { randomizer, fors, bottom, middle, top, layerChainValues, layerPath } = SIG_LAYOUT
for (const offset of [randomizer, fors, fors + 16, ...[bottom, middle, top].flatMap(i => [i, i + layerChainValues, i + layerPath])]) {
  const changed = original.slice()
  changed[offset] ^= 1
  mutations.push(["tamper-" + offset, changed])
}
for (const [label, bytes] of mutations) {
  const bad = structuredClone(first)
  bad.signatures[0].signature = bytesToHex(bytes)
  if (label !== "short") assert.equal(sigHash(bad), sigHash(first))
  scenario.steps.unshift({ name: "custom-" + label, expect: "reject", raw: encodeTx(bad), amount: amountText })
}

// Nonces: first 0 -> 2, repeat 2 -> 3, rotation 3 -> 4.
scenario.steps.push(
  { name: "custom-rotation", expect: "rotate", raw: encodeTx(signed(3n, oldKey, true)), amount: "0" },
  { name: "custom-old-key", expect: "reject", raw: encodeTx(signed(4n)), amount: amountText },
  { name: "custom-new-key", expect: "send", raw: encodeTx(signed(4n, newKey)), amount: amountText },
)

// ERC-1271 application proofs over the domain-separated digest for this chain and account.
const appHash = keccak256(toHex("local-only application message"))
const wrapped = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }], [tag, chainId, sender, appHash]))
function proof(key: LeanSphincsSigner) {
  const signature = key.sign(hexToBytes(wrapped))
  assert.equal(verify(key.publicKey, hexToBytes(wrapped), signature), true)
  return { signature: bytesToHex(signature), calldata: encodeFunctionData({ abi: accountAbi, functionName: "isValidSignature", args: [appHash, bytesToHex(signature)] }) }
}
const oldProof = proof(oldKey)
const newProof = proof(newKey)

// Contract probes run before any step: the pinned verifier accepts the ERC-1271 digest and rejects a cross-key proof.
const verifierProbe = (path: string, pk: Hex, signature: Hex, ok: boolean) => ({
  path, to: verifierAddress, expected: toHex(ok ? 1 : 0, { size: 32 }),
  input: concat(["0xde12c640", encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes" }], [pk, wrapped, signature])]),
})
const probes = [
  verifierProbe("verifier old key ERC-1271 digest", oldPk, oldProof.signature, true),
  verifierProbe("verifier new key ERC-1271 digest", newPk, newProof.signature, true),
  verifierProbe("verifier old key with new proof", oldPk, newProof.signature, false),
]

const validation = createGas + verifyGas + 100n
assert(validation < 500_000n, `first-spend validation limits ${validation}`)
console.error(`custom account: runtime=${runtimeBytes} bytes sender=${sender} create=${createGas} verify=${verifyGas} firstValidation=${validation} initcodeHash=${keccak256(initcode)}`)
console.log(JSON.stringify({
  ...scenario, probes, oldProof: oldProof.calldata, newProof: newProof.calldata,
  account: { initcodeHash: keccak256(initcode), oldKey: oldPk, newKey: newPk, erc1271Tag: tag, salt },
}))
