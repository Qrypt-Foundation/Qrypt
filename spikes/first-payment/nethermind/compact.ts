import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { bytesToHex, concat, encodeFunctionData, hexToBytes, keccak256, parseAbi, toHex, type Hex } from "viem"
import { create2Address, create2Frame, CREATE2_DEPLOYER, encodeTx, Flag, frame, Mode, Scheme, sigHash, withMaxFee } from "@qpay/frametx"
import { amount, chainId, deployerRuntime, key, legacy, ntt, publicKey, recipient, verifier } from "./control.ts"
import { lifecycle } from "./lifecycle.ts"

const variant = process.argv[2]
assert(variant === "inline" || variant === "proxy")
const source = readFileSync(new URL("../falcon/yul/CompactFalconAccount.yul", import.meta.url), "utf8")
  .replaceAll("__VERIFIER__", legacy.verifier.toLowerCase())
  .replace("__LOAD_INITIAL_COMMITMENT__", variant === "inline"
    ? "codecopy(0x920, sub(codesize(),32), 32)"
    : "extcodecopy(address(), 0x920, sub(extcodesize(address()), 32), 32)")
const solc = process.env.SOLC || "solc"
assert.match(execFileSync(solc, ["--version"], { encoding: "utf8" }), /Version: 0\.8\.30\+/)
const output = JSON.parse(execFileSync(solc, ["--standard-json"], {
  encoding: "utf8",
  input: JSON.stringify({
    language: "Yul", sources: { "acc.yul": { content: source } },
    settings: { optimizer: { enabled: true, runs: 1 }, evmVersion: "cancun",
      outputSelection: { "*": { "*": ["evm.bytecode.object", "evm.deployedBytecode.object"] } } },
  }),
}))
assert(output.contracts, JSON.stringify(output.errors))
const evm = output.contracts["acc.yul"].QryptCompactFalconAccount.evm
const build = { bytecode: `0x${evm.bytecode.object}` as Hex, deployedBytecode: `0x${evm.deployedBytecode.object}` as Hex }
const implementation = create2Address(toHex(0, { size: 32 }), build.bytecode)
// Changing this template or the compiler settings can strand a prefunded address.
assert.equal(keccak256(build.bytecode), variant === "inline"
  ? "0x74f8f8d09323c9155005a977a306fdcd46cf63982a0b8d06bd9d4428c985dab3"
  : "0x61c5e8cf0041f782982e2c320d758d29067f7c52477ff439c4e22f91f1921fb7")
if (variant === "proxy") assert.equal(implementation.toLowerCase(), "0xd9516526adb5f5c4753412b1829857da3cdc0a56")
assert.equal(keccak256(deployerRuntime), "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989")
const contracts: Record<string, Hex> = { [CREATE2_DEPLOYER]: deployerRuntime, [legacy.verifier]: verifier }
if (variant === "proxy") contracts[implementation] = build.deployedBytecode
const proxy = concat(["0x363d3d373d3d3d363d73", implementation, "0x5af43d82803e903d91602b57fd5bf3"])
const runtime = concat([variant === "inline" ? build.deployedBytecode : proxy, keccak256(publicKey)])
const init = (pk: Hex) => variant === "inline" ? concat([build.bytecode, keccak256(pk)]) :
  concat(["0x3d604d80600a3d3981f3", proxy, keccak256(pk)])
const salt = keccak256(publicKey)
const sender = create2Address(salt, init(publicKey))
const rotated = key("qrypt-rotated-test-only")
const nextCommitment = keccak256(ntt(rotated.publicKeyCoeffs))
const accountAbi = parseAbi(["function rotateKeyCommitment(bytes32)", "function isValidSignature(bytes32,bytes) returns (bytes4)"])
function signed(nonce: bigint, restored = key(), rotate = false) {
  const witness = ntt(restored.publicKeyCoeffs)
  if (nonce === 0n) assert.equal(create2Address(keccak256(witness), init(witness)), sender)
  const inline = variant === "inline"
  const create = create2Frame(salt, init(witness), inline ? 155_000n : 80_000n)
  const tx = withMaxFee({
    sender, chainId, nonceKeys: [], nonce,
    fees: { maxFee: 0n, maxPriorityFeePerGas: 1_000_000n },
    signatures: [{ scheme: Scheme.ARBITRARY, signer: null, msg: null, signature: toHex(new Uint8Array(1064)) }],
    frames: [
      ...(nonce === 0n ? [{ ...create, mode: Mode.DEFAULT }] : []),
      frame(Mode.VERIFY, { flags: Flag.EXECUTION_AND_PAYMENT, target: null, data: witness, execution: inline ? 340_000n : 370_000n }),
      rotate ? frame(Mode.SENDER, { target: sender, execution: 80_000n, data: encodeFunctionData({
        abi: accountAbi, functionName: "rotateKeyCommitment", args: [nextCommitment],
      }) }) : frame(Mode.SENDER, { target: recipient, value: amount, execution: 80_000n }),
    ],
  }, 20_000_000n)
  tx.signatures[0].signature = bytesToHex(restored.sign(hexToBytes(sigHash(tx))))
  return tx
}
const scenario = await lifecycle(variant, contracts, runtime, signed(0n), signed(2n), signed(1n))
const digest = keccak256(toHex("local-only application message"))
function probe(signer: ReturnType<typeof key>) {
  const proof = concat([bytesToHex(signer.sign(hexToBytes(digest))), ntt(signer.publicKeyCoeffs)])
  return encodeFunctionData({ abi: accountAbi, functionName: "isValidSignature", args: [digest, proof] })
}
scenario.steps.push(
  { name: variant + "-rotation", expect: "rotate", raw: encodeTx(signed(3n, key(), true)), amount: "0" },
  { name: variant + "-old-key", expect: "reject", raw: encodeTx(signed(4n)), amount: amount.toString() },
  { name: variant + "-new-key", expect: "send", raw: encodeTx(signed(4n, rotated)), amount: amount.toString() },
)
console.log(JSON.stringify({ ...scenario, oldProof: probe(key()), newProof: probe(rotated) }))
