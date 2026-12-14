// Replay the bundled migration transactions only. This model checks signatures and
// key transitions, but does not implement gas accounting or general EVM execution.
import { decodeFunctionData, getAddress, hexToBytes, parseAbi, size, slice, type Address, type Hex } from "viem"
import { CREATE2_DEPLOYER, decodeTx, Mode, sigHash } from "@qpay/frametx"
import { verify as verifyLean } from "../../../lean/leansphincs"
import { keyProofDigest, type AgileIdentity, type ChainObservation } from "./account"
import { falconCommitment, verifyFalcon } from "./falcon"
import { agileProfile as P, ZERO } from "./profile"

const accountAbi = parseAbi(["function setFalconKey(bytes,bytes)"])

/** One account's code, key commitment and nonce, changed only by transactions that the contract would accept. */
export class OfflineLedger {
  code: Hex = "0x"
  commitment: Hex = ZERO
  nonce = 0n
  readonly sent: { to: Address; value: bigint }[] = []
  readonly id: AgileIdentity
  constructor(id: AgileIdentity) { this.id = id }

  observe(): ChainObservation {
    return { chainId: this.id.chainId, code: this.code, keyCommitment: this.commitment, nonce: this.nonce }
  }

  /** `rejected` leaves no trace. `included` spends the nonce even when a later frame fails. */
  submit(raw: Hex): { included: false; reason: string } | { included: true; failed: string[] } {
    const tx = decodeTx(raw)
    const reject = (reason: string) => ({ included: false as const, reason })
    if (tx.chainId !== this.id.chainId) return reject("wrong chain")
    if (getAddress(tx.sender) !== this.id.address) return reject("unknown sender")
    if (tx.nonce !== this.nonce) return reject("nonce mismatch")
    const frames = [...tx.frames]
    let code = this.code
    if (frames[0]?.mode === Mode.DEFAULT) {
      const create = frames.shift()!
      if (code !== "0x" || create.target?.toLowerCase() !== CREATE2_DEPLOYER.toLowerCase()) return reject("bad creation frame")
      if (create.data.toLowerCase() !== (this.id.salt + this.id.init.slice(2)).toLowerCase()) return reject("creation does not match sender")
      code = this.id.runtime
    }
    if (code !== this.id.runtime) return reject("no account code")
    const verify = frames.shift()
    if (verify?.mode !== Mode.VERIFY || tx.signatures.length !== 1) return reject("missing VERIFY")
    const digest = sigHash(tx)
    const sig = tx.signatures[0].signature
    const lean = slice(code, -32)
    const ok =
      this.commitment === ZERO
        ? verify.data === "0x" && size(sig) === P.leanSignatureBytes && verifyLean(hexToBytes(lean), hexToBytes(digest), hexToBytes(sig)) === true
        : size(verify.data) === P.falconKeyBytes && falconCommitment(verify.data) === this.commitment && verifyFalcon(verify.data, digest, sig)
    if (!ok) return reject("VERIFY reverted")
    // CREATE2 initializes the nonce to one before payment approval increments it.
    this.nonce += this.code === "0x" ? 2n : 1n
    this.code = code
    const failed: string[] = []
    for (const f of frames) {
      if (f.target && getAddress(f.target) === this.id.address) {
        if (!this.setFalconKey(f.data)) failed.push("setFalconKey reverted")
      } else this.sent.push({ to: getAddress(f.target!), value: f.value })
    }
    return { included: true, failed }
  }

  private setFalconKey(data: Hex) {
    try {
      const { functionName, args } = decodeFunctionData({ abi: accountAbi, data })
      if (functionName !== "setFalconKey") return false
      const [key, proof] = args
      if (size(key) !== P.falconKeyBytes || size(proof) !== P.falconSignatureBytes) return false
      const next = falconCommitment(key)
      if (next === this.commitment) return false
      if (!verifyFalcon(key, keyProofDigest(this.id.chainId, this.id.address, this.commitment, next), proof)) return false
      this.commitment = next
      return true
    } catch {
      return false
    }
  }
}
