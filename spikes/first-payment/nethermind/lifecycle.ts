import assert from "node:assert/strict"
import { privateKeyToAddress } from "viem/accounts"
import { toHex } from "viem"
import { Flag, Mode, frame, sigHash, withMaxFee, unsignedSecp256k1, secp256k1Signature, encodeTx, type FrameTx } from "@qpay/frametx"
import { keccak256, type Address, type Hex } from "viem"

export async function lifecycle(name: string, contracts: Record<string, Hex>, runtime: Hex, first: FrameTx, next: FrameTx, rebuilt: FrameTx) {
  assert.equal(first.nonce, 0n)
  assert.equal(next.nonce, 2n)
  assert.equal(first.sender, next.sender)
  assert.equal(first.frames.length, 3)
  assert.equal(next.frames.length, 2)
  assert.equal(first.frames[2].target, next.frames[1].target)
  assert.equal(first.frames[2].value, next.frames[1].value)
  const recipient = first.frames[2].target as Address
  const step = (suffix: string, expect: string, tx: FrameTx) => ({
    name: name + "-" + suffix, expect, raw: encodeTx(tx), amount: first.frames[2].value.toString(),
  })
  const altered = structuredClone(first)
  altered.frames[2].value += 1n
  const wrongChain = structuredClone(first)
  wrongChain.chainId += 1n
  // Someone else publishes the exact creation data before the signed payment lands.
  const helper = keccak256(toHex("independent-test-deployer"))
  const setup: FrameTx = withMaxFee({
    chainId: first.chainId, sender: privateKeyToAddress(helper), fees: first.fees, nonce: 0n, nonceKeys: [],
    frames: [
      frame(Mode.VERIFY, { flags: Flag.EXECUTION_AND_PAYMENT, target: null, execution: 20_000n }),
      { ...first.frames[0], mode: Mode.SENDER },
    ],
    signatures: [unsignedSecp256k1(null)],
  }, 20_000_000n)
  setup.signatures[0].signature = await secp256k1Signature(sigHash(setup), helper)
  assert.equal(rebuilt.frames.length, 2)
  return {
    predeployed: [step("outside-create", "setup", setup), step("stale-first", "replay", first),
      step("rebuilt", "send", rebuilt), step("repeat", "send", next)],
    chain: Number(first.chainId), sender: first.sender, recipient, contracts,
    funding: "1000000000000000000", runtimeHash: keccak256(runtime),
    steps: [
      step("wrong-chain", "wrongChain", wrongChain),
      step("altered-payment", "reject", altered),
      step("first", "first", first),
      step("replay", "replay", first),
      step("repeat", "send", next),
    ],
  }
}
