// Public local-only test key material. No RPC, funds, or credentials required.
import assert from "node:assert/strict"
import { bytesToHex, hexToBytes, keccak256, toHex } from "viem"
import { privateKeyToAddress } from "viem/accounts"
import { accountAddress, accountInitcode, accountSalt, create2Frame, CREATE2_DEPLOYER, encodeTx, Flag,
  frame, Mode, Scheme, secp256k1Signature, sigHash, unsignedSecp256k1, withMaxFee, type FrameTx } from "@qpay/frametx"

import { amount, chainId, deployerRuntime, key, legacy, ntt, publicKey, recipient, verifier } from "./control.ts"

const sender = accountAddress(legacy.accountCode, legacy.verifier, publicKey)
const create = create2Frame(accountSalt(publicKey), accountInitcode(legacy.accountCode, legacy.verifier, publicKey), 2_000_000n)
const fees = { maxFee: 0n, maxPriorityFeePerGas: 1_000_000n }
const verify = frame(Mode.VERIFY, { flags: Flag.EXECUTION_AND_PAYMENT, target: null, execution: 420_000n })
const pay = frame(Mode.SENDER, { target: recipient, value: amount, execution: 80_000n })
const unsigned = { scheme: Scheme.ARBITRARY, signer: null, msg: null, signature: toHex(new Uint8Array(1064)) }

function payment(nonce: bigint, deploy = false) {
  const restored = key()
  assert.equal(accountAddress(legacy.accountCode, legacy.verifier, ntt(restored.publicKeyCoeffs)), sender)
  const frames = deploy ? [{ ...create, mode: Mode.DEFAULT }, verify, pay] : [verify, pay]
  const tx = withMaxFee({ chainId, sender, frames, fees, signatures: [{ ...unsigned }], nonceKeys: [], nonce }, 20_000_000n)
  tx.signatures[0].signature = bytesToHex(restored.sign(hexToBytes(sigHash(tx))))
  return tx
}

// Recreate the existing operator-deployed account before testing self-payment.
const setupKey = keccak256(toHex("qrypt-fixture-setup-only"))
const setup: FrameTx = withMaxFee({
  chainId, sender: privateKeyToAddress(setupKey), fees, nonce: 0n, nonceKeys: [],
  frames: [{ ...verify, limits: { execution: 20_000n, state: 0n } }, { ...create, mode: Mode.SENDER }],
  signatures: [unsignedSecp256k1(null)],
}, 20_000_000n)
setup.signatures[0].signature = await secp256k1Signature(sigHash(setup), setupKey)
const first = payment(1n)
const altered = structuredClone(first)
altered.frames[1].value += 1n
const step = (name: string, expect: string, tx: FrameTx) => ({ name, expect, raw: encodeTx(tx), amount: amount.toString() })
console.log(JSON.stringify({
  chain: Number(chainId), sender, recipient, funding: "1000000000000000000", runtimeHash: legacy.accountCodeHash,
  contracts: {
    [CREATE2_DEPLOYER]: deployerRuntime,
    [legacy.verifier]: verifier,
  },
  steps: [
    step("legacy-deferred", "overBudget", payment(0n, true)),
    step("legacy-initialization", "setup", setup),
    step("legacy-altered-payment", "reject", altered),
    step("legacy-self-pay", "send", first),
    step("legacy-replay", "replay", first),
    step("legacy-repeat", "send", payment(2n)),
  ],
}))
