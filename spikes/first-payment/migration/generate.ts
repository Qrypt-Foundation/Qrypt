// Same-address migration from leanSPHINCS to Falcon-512. Writes a QRYPT_CASE for nethermind/QryptFirstPayment.cs.
// Historical input supplies only the pinned leanSPHINCS verifier code. Every key is public, local-only test material.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { bytesToHex, concat, encodeAbiParameters, encodeFunctionData, hexToBytes, keccak256, parseAbi, toHex, type Hex } from "viem"
import { create2Address, create2Frame, CREATE2_DEPLOYER, encodeTx, Flag, frame, Mode, Scheme, sigHash, withMaxFee, type FrameTx } from "@qpay/frametx"
import { LeanSphincsSigner, SIG_SIZE, verify } from "../lean/src/leansphincs.ts"
import { amount, chainId, deployerRuntime, key, legacy, ntt, recipient, verifier as falconVerifier } from "../nethermind/control.ts"
import { lifecycle } from "../nethermind/lifecycle.ts"

const leanVerifier = "0x6965c62ad830067492f1b5528aaef376a4ac4f76"
const { contracts: historical } = JSON.parse(readFileSync(process.argv[2], "utf8")) as { contracts: Record<string, Hex> }
assert.equal(keccak256(historical[leanVerifier]), "0xcb1899cf8beccc7a966a04de3bdff0f24a4b32d6368fcfbb8c4d139b10b17aa9")
assert.equal(legacy.verifier.toLowerCase(), "0x1a6b5134731c8412c47ac88eff29a9937a9c269a")

const solc = process.env.SOLC || "solc"
assert.match(execFileSync(solc, ["--version"], { encoding: "utf8" }), /Version: 0\.8\.30\+/)
const output = JSON.parse(execFileSync(solc, ["--standard-json"], {
  encoding: "utf8",
  input: JSON.stringify({
    language: "Yul", sources: { "acc.yul": { content: readFileSync(new URL("MigratingAccount.yul", import.meta.url), "utf8") } },
    settings: { optimizer: { enabled: true, runs: 1 }, evmVersion: "cancun",
      outputSelection: { "*": { "*": ["evm.bytecode.object", "evm.deployedBytecode.object"] } } },
  }),
}))
assert(output.contracts, JSON.stringify(output.errors))
const evm = output.contracts["acc.yul"].QryptMigratingAccount.evm
const template: Hex = `0x${evm.bytecode.object}`
// Changing the template or the compiler settings moves every address derived from a lean key.
assert.equal(keccak256(template), "0x8cc5cef6d38879a06f7882288167b0159d25b5eabd3afc5f0d9fd1f9b1b19d4d")
assert.equal(keccak256(deployerRuntime), "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989")

const lean = () => new LeanSphincsSigner(hexToBytes(keccak256(toHex("qrypt-lean-migration-test-only"))))
const leanKey = bytesToHex(lean().publicKey)
const init = concat([template, leanKey])
const runtime = concat([`0x${evm.deployedBytecode.object}`, leanKey])
const salt = keccak256(leanKey)
const sender = create2Address(salt, init)
const falcon = () => key("qrypt-migration-falcon-test-only")
const stranger = () => key("qrypt-migration-stranger-test-only")
const falconKey = ntt(falcon().publicKeyCoeffs)
const commitment = keccak256(falconKey)

const accountAbi = parseAbi(["function setFalconKey(bytes,bytes)", "function isValidSignature(bytes32,bytes) returns (bytes4)"])
// The new key's proof of possession, bound to chain, account, previous commitment (zero in lean mode) and new commitment.
function keyProof(previous: Hex, next: Hex) {
  const typehash = keccak256(toHex("QryptFalconKey(uint256 chainId,address account,bytes32 previous,bytes32 next)"))
  assert.equal(typehash, "0xf038c1d7c04ce2924c7f32486235799056397c6b44f45932d49e60cb8e7c7c59")
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }],
    [typehash, chainId, sender, previous, next]))
}
const migrate = encodeFunctionData({ abi: accountAbi, functionName: "setFalconKey",
  args: [falconKey, bytesToHex(falcon().sign(hexToBytes(keyProof(toHex(0, { size: 32 }), commitment))))] })

function build(nonce: bigint, by: "lean" | "falcon" | "stranger", management?: Hex): FrameTx {
  const falconSigner = by === "falcon" ? falcon() : by === "stranger" ? stranger() : null
  const create = { ...create2Frame(salt, init, 260_000n), mode: Mode.DEFAULT }
  const verifyFrame = falconSigner
    ? frame(Mode.VERIFY, { flags: Flag.EXECUTION_AND_PAYMENT, target: null, data: ntt(falconSigner.publicKeyCoeffs), execution: 340_000n })
    : frame(Mode.VERIFY, { flags: Flag.EXECUTION_AND_PAYMENT, target: null, execution: 110_000n })
  const final = management
    ? frame(Mode.SENDER, { target: sender, execution: 450_000n, data: management })
    : frame(Mode.SENDER, { target: recipient, value: amount, execution: 80_000n })
  const tx = withMaxFee({
    sender, chainId, nonceKeys: [], nonce,
    fees: { maxFee: 0n, maxPriorityFeePerGas: 1_000_000n },
    signatures: [{ scheme: Scheme.ARBITRARY, signer: null, msg: null, signature: toHex(new Uint8Array(falconSigner ? 1064 : SIG_SIZE)) }],
    frames: [...(nonce === 0n ? [create] : []), verifyFrame, final],
  }, 20_000_000n)
  const digest = hexToBytes(sigHash(tx))
  if (falconSigner) tx.signatures[0].signature = bytesToHex(falconSigner.sign(digest))
  else {
    const signer = lean()
    assert.equal(create2Address(keccak256(bytesToHex(signer.publicKey)), concat([template, bytesToHex(signer.publicKey)])), sender)
    const signature = signer.sign(digest)
    assert.equal(verify(signer.publicKey, digest, signature), true)
    tx.signatures[0].signature = bytesToHex(signature)
  }
  return tx
}

const contracts: Record<string, Hex> = { [CREATE2_DEPLOYER]: deployerRuntime, [leanVerifier]: historical[leanVerifier], [legacy.verifier]: falconVerifier }
const scenario = await lifecycle("migration", contracts, runtime, build(0n, "lean"), build(2n, "lean"), build(1n, "lean"))
const step = (name: string, expect: string, tx: FrameTx, value = amount) =>
  ({ name: "migration-" + name, expect, raw: encodeTx(tx), amount: value.toString() })
// Corrupt a byte inside the Falcon proof, then correctly sign the outer transaction.
const damaged = hexToBytes(migrate)
damaged[damaged.length - 32] ^= 1
scenario.steps.push(
  step("falcon-before-migration", "reject", build(3n, "falcon")),
  step("bad-possession", "failedRotation", build(3n, "lean", bytesToHex(damaged)), 0n),
  step("migrate", "rotate", build(4n, "lean", migrate), 0n),
  step("old-lean-key", "reject", build(5n, "lean")),
  step("stranger-falcon-key", "reject", build(5n, "stranger")),
  step("new-falcon-key", "send", build(5n, "falcon")),
  step("new-falcon-repeat", "send", build(6n, "falcon")),
)
const message = keccak256(toHex("local-only application message"))
const oldProof = encodeFunctionData({ abi: accountAbi, functionName: "isValidSignature",
  args: [message, bytesToHex(lean().sign(hexToBytes(message)))] })
const newProof = encodeFunctionData({ abi: accountAbi, functionName: "isValidSignature",
  args: [message, concat([bytesToHex(falcon().sign(hexToBytes(message))), falconKey])] })
console.log(JSON.stringify({ ...scenario, leanKey, falconCommitment: commitment, oldProof, newProof }))
