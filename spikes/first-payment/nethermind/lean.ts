// Independently build with Qrypt's frame encoder and the Daisugi-era signer.
// Historical input supplies only deployed code. The key, digest and signatures are new.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { encodeAbiParameters, bytesToHex, concat, encodeFunctionData, getContractAddress, hexToBytes, keccak256, parseAbi, toHex, type Hex } from "viem"
import { encodeTx, Flag, frame, Mode, Scheme, sigHash, withMaxFee } from "@qpay/frametx"
import { LeanSphincsSigner, SIG_LAYOUT, SIG_SIZE, verify } from "../lean/src/leansphincs.ts"
import { lifecycle } from "./lifecycle.ts"
import { amount, chainId, recipient } from "./control.ts"

const { contracts } = JSON.parse(readFileSync(process.argv[2], "utf8"))
const factory = "0x605c0b9e96313679805def28e5cbdf11bc6d7579"
const impl = "0x80983a0815bd01709e14515bd02c58db48af184d"
const salt = toHex(0, { size: 32 })
const restore = () => new LeanSphincsSigner(hexToBytes(keccak256(toHex("qrypt-lean-control-only"))))
function identity(pk: Hex) {
  const runtime = concat(["0x363d3d373d3d3d363d73", impl, "0x5af43d82803e903d91602b57fd5bf3", pk])
  const bytecode = concat(["0x3d604d80600a3d3981f3", runtime])
  return { runtime, sender: getContractAddress({ opcode: "CREATE2", from: factory, salt, bytecode }) }
}
const { sender, runtime } = identity(bytesToHex(restore().publicKey))
function signed(nonce: bigint) {
  const signer = restore()
  const pk = bytesToHex(signer.publicKey)
  assert.equal(identity(pk).sender, sender)
  const create = frame(Mode.DEFAULT, {
    target: factory, execution: 80_000n, state: 450_000n,
    data: encodeFunctionData({ abi: parseAbi(["function createAccount(bytes32 key, bytes32 salt)"]), args: [pk, salt] }),
  })
  const tx = withMaxFee({
    sender, chainId, nonceKeys: [], nonce,
    fees: { maxFee: 0n, maxPriorityFeePerGas: 1_000_000n },
    signatures: [{ scheme: Scheme.ARBITRARY, signer: null, msg: null, signature: toHex(new Uint8Array(SIG_SIZE)) }],
    frames: [
      ...(nonce === 0n ? [create] : []),
      frame(Mode.VERIFY, { flags: Flag.EXECUTION_AND_PAYMENT, target: sender, execution: 100_000n }),
      frame(Mode.SENDER, { target: recipient, value: amount, execution: 80_000n }),
    ],
  }, 20_000_000n)
  const message = hexToBytes(sigHash(tx))
  const signature = signer.sign(message)
  assert.equal(verify(signer.publicKey, message, signature), true)
  tx.signatures[0].signature = bytesToHex(signature)
  return tx
}
const first = signed(0n)
const scenario = await lifecycle("lean", contracts, runtime, first, signed(2n), signed(1n))
const digest = hexToBytes(sigHash(first))
const other = new LeanSphincsSigner(hexToBytes(keccak256(toHex("other-test-key"))))
const wrong = other.sign(digest)
assert(verify(other.publicKey, digest, wrong))
const original = hexToBytes(first.signatures[0].signature)
const mutations: [string, Uint8Array][] = [["wrong-key", wrong]]
const { randomizer, fors, bottom, middle, top, layerChainValues, layerPath } = SIG_LAYOUT
for (const offset of [randomizer, fors, fors + 16, ...[bottom, middle, top].flatMap(i => [i, i + layerChainValues, i + layerPath])]) {
  const changed = original.slice()
  changed[offset] ^= 1
  mutations.push(["tamper-" + offset, changed])
}
for (const [label, bytes] of mutations) {
  const bad = structuredClone(first)
  bad.signatures[0].signature = bytesToHex(bytes)
  assert.equal(sigHash(bad), sigHash(first))
  scenario.steps.unshift({ name: "lean-" + label, expect: "reject", raw: encodeTx(bad), amount: amount.toString() })
}

// The verifier takes two bytes32 arguments. A short key or message has no faithful ABI encoding.
const vectors = new URL("../lean/vectors/ethlib/", import.meta.url)
const probes = []
for (const [, path] of readFileSync(new URL("SHA256SUMS", vectors), "utf8").matchAll(/  (verify\/[a-z0-9_]+\/data\.yaml)$/gm)) {
  const yaml = readFileSync(new URL(path, vectors), "utf8")
  const field = (name: string) => yaml.match(new RegExp(name + ": '(0x[0-9a-f]*)'"))![1] as Hex
  const pk = field("public_key"), msg = field("message")
  if (pk.length !== 66 || msg.length !== 66) continue
  const args = encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes" }], [pk, msg, field("signature")])
  const result = JSON.parse(yaml.match(/^output: (true|false|null)$/m)![1])
  // Invalid lengths (EthLib null) revert with the actual length in a Solidity custom error.
  const length = (field("signature").length - 2) / 2
  const expected = result === null ? concat(["0x2c33b568", toHex(length, { size: 32 })]) : toHex(result ? 1 : 0, { size: 32 })
  probes.push({ path, to: "0x6965c62ad830067492f1b5528aaef376a4ac4f76", input: concat(["0xde12c640", args]), expected })
}
assert.equal(probes.length, 24)
probes.push({ path: "factory address", to: factory, input: concat(["0xd3a39686", bytesToHex(restore().publicKey), salt]), expected: toHex(BigInt(sender), { size: 32 }) })
console.log(JSON.stringify({ ...scenario, probes }))
