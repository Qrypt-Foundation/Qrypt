// Offline lifecycle demo for the agile account. Public test keys from fixed labels: never fund these addresses.
// OfflineLedger restates the contract's rules in TypeScript for demos. It is not an EVM; the Nethermind harness in
// spikes/first-payment/migration is what tested the contract. Nothing here reads or writes a network.
import { bytesToHex, hexToBytes, keccak256, toHex, type Address, type Hex } from "viem"
import { OfflineLedger } from "./ledger"
export { OfflineLedger } from "./ledger"
import { falconFromSeed } from "@qpay/falcon"
import { LeanSphincsSigner } from "../../../lean/leansphincs"
import {
  agileIdentity,
  attachSignature,
  buildKeyChange,
  buildSpend,
  checkKeyProof,
  checkRestore,
  confirmKeyChange,
  keyProofRequest,
  readState,
  restoreRequirements,
  type ActiveKey,
  type FalconKey,
  type LeanKey,
  type AgileState,
  type PreparedTx,
  type Review,
} from "./account"
import { falconCommitment, nttKey } from "./falcon"
import { agileProfile as P } from "./profile"

export interface TestSigner<K extends ActiveKey = ActiveKey> {
  key: K
  sign(digest: Hex): Hex
}

/** Labels match spikes/first-payment/migration/generate.ts, so the address is the one the harness exercised. */
export function testSigners() {
  const lean = new LeanSphincsSigner(hexToBytes(keccak256(toHex("qrypt-lean-migration-test-only"))))
  const falcon = (label: string): TestSigner<FalconKey> => {
    const f = falconFromSeed(hexToBytes(keccak256(toHex(label))))
    return { key: { scheme: "falcon512", key: nttKey(f.publicKeyCoeffs) }, sign: (d) => bytesToHex(f.sign(hexToBytes(d))) }
  }
  return {
    lean: { key: { scheme: "leanSPHINCS", publicKey: bytesToHex(lean.publicKey) }, sign: (d: Hex) => bytesToHex(lean.sign(hexToBytes(d))) } as TestSigner<LeanKey>,
    falcon: falcon("qrypt-migration-falcon-test-only"),
    stranger: falcon("qrypt-migration-stranger-test-only"),
  }
}
export type LifecycleSigners = ReturnType<typeof testSigners>

export interface LifecycleStep {
  name: string
  /** What the wallet or ledger decided. Deterministic for fixed keys. */
  outcome: string
  state: AgileState
  review?: Review
  /** Signed envelope, when one was produced. Falcon signing is randomized, so these bytes vary between runs. */
  raw?: Hex
}

const refusal = (f: () => unknown) => {
  try {
    f()
    return "accepted"
  } catch (e) {
    return "refused: " + (e as Error).message
  }
}

/**
 * Runs the whole account life on the offline ledger: first payment, refusals before migration, a caught bad proof,
 * the switch, refusals of the old scheme, a Falcon payment and restore checks.
 */
export function runAgileLifecycle(signers: LifecycleSigners = testSigners(), chainId = 31337n) {
  const { lean, falcon, stranger } = signers
  const id = agileIdentity(lean.key.publicKey, chainId)
  const ledger = new OfflineLedger(id)
  const steps: LifecycleStep[] = []
  const state = () => readState(id, ledger.observe())
  const record = (name: string, outcome: string, extra: Partial<LifecycleStep> = {}) => steps.push({ name, outcome, state: state(), ...extra })
  const send = (name: string, prepared: PreparedTx, signer: TestSigner) => {
    const { raw } = attachSignature(prepared, signer.sign(prepared.digest))
    const result = ledger.submit(raw)
    const outcome = !result.included ? "rejected: " + result.reason : result.failed.length ? "included, " + result.failed.join(", ") : "included"
    record(name, outcome, { review: prepared.review, raw })
    return raw
  }
  const fee = 20_000_000n
  const pay = { kind: "send" as const, to: "0x4523452345234523452345234523452345234523" as Address, value: 10n ** 16n }

  record("identity", `address ${id.address}, runtime ${id.runtimeHash}`)
  send("first-payment", buildSpend(id, state(), lean.key, pay, fee), lean)
  record("falcon-before-migration", refusal(() => buildSpend(id, state(), falcon.key, pay, fee)))

  const incoming = falcon.key.key
  const request = keyProofRequest(id, state(), incoming)
  const goodProof = falcon.sign(request.digest)
  const damaged = bytesToHex(hexToBytes(goodProof).map((b, i, a) => (i === a.length - 32 ? b ^ 1 : b)))
  record("bad-possession-proof", refusal(() => checkKeyProof(id, state(), incoming, damaged)))
  record("proof-for-other-chain", refusal(() => checkKeyProof(agileIdentity(lean.key.publicKey, chainId + 1n), state(), incoming, goodProof)))

  const before = state()
  const migration = buildKeyChange(id, before, lean.key, checkKeyProof(id, before, incoming, goodProof), fee)
  send("migrate", migration, lean)
  record("confirm-migration", JSON.stringify(confirmKeyChange(migration, state())))

  record("old-lean-key", refusal(() => buildSpend(id, state(), lean.key, pay, fee)))
  // A stale wallet that still believes it is in lean mode signs anyway: the account refuses it.
  send("stale-lean-envelope", buildSpend(id, { kind: "lean", nonce: ledger.nonce }, lean.key, pay, fee), lean)
  record("stranger-falcon-key", refusal(() => buildSpend(id, state(), stranger.key, pay, fee)))
  send("falcon-payment", buildSpend(id, state(), falcon.key, pay, fee), falcon)
  send("falcon-repeat", buildSpend(id, state(), falcon.key, pay, fee), falcon)

  const bundle = restoreRequirements(id, state())
  record("restore-with-lean-key", refusal(() => checkRestore(bundle, ledger.observe(), lean.key)))
  record("restore-with-falcon-key", refusal(() => checkRestore(bundle, ledger.observe(), falcon.key)))
  record("restore-without-identity", refusal(() => checkRestore({ ...bundle, leanPublicKey: falcon.key.key.slice(0, 66) as Hex }, ledger.observe(), falcon.key)))
  record(
    "existing-wallet",
    refusal(() => readState(id, { ...ledger.observe(), code: `0x363d3d373d3d3d363d73${P.leanVerifier.slice(2)}5af43d82803e903d91602b57fd5bf3` }))
  )
  return { profile: P.id, chainId, address: id.address, leanPublicKey: id.leanPublicKey, commitment: falconCommitment(incoming), restore: bundle, steps }
}

/** The run without signature bytes: equal across runs for the same keys. */
export const transcript = (report: ReturnType<typeof runAgileLifecycle>) =>
  report.steps.map(({ name, outcome, state, review }) => ({ name, outcome, state, title: review?.title }))
