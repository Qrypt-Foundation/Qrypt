// Offline checks for packages/protocol/src/agile. No RPC, funds or credentials. Keys are public test labels.
import assert from "node:assert/strict"
import { bytesToHex, decodeFunctionData, hexToBytes, keccak256, parseAbi, toFunctionSelector, toHex, type Address, type Hex } from "viem"
import { decodeTx, encodeTx, Mode, sigHash } from "@qpay/frametx"
import { falconFromSeed } from "@qpay/falcon"
import {
  agileIdentity,
  agileProfile as P,
  appSignature,
  attachSignature,
  buildKeyChange,
  buildSpend,
  checkKeyProof,
  checkRestore,
  coefficientKey,
  confirmKeyChange,
  falconCommitment,
  keyProofRequest,
  nttKey,
  readState,
  restoreRequirements,
  verifyFalcon,
  type AgileState,
  type KeyProof,
  type Spend,
} from "../packages/protocol/src/agile/index.ts"
import { OfflineLedger, runAgileLifecycle, testSigners, transcript } from "../packages/protocol/src/agile/example.ts"
import fixture from "../packages/protocol/src/agile/fixtures/harness-migration.json"
import { ntt as referenceNtt } from "../spikes/first-payment/nethermind/ntt.ts"
import { identity as daisugiIdentity } from "../app/src/lib/lean/account.ts"

const ZERO = toHex(0, { size: 32 })
const fee = 20_000_000n
const recipient: Address = "0x4523452345234523452345234523452345234523"
const pay = { kind: "send" as const, to: recipient, value: 10n ** 16n }
let checks = 0
const pass = (label: string) => {
  checks++
  console.log("PASS", label)
}

// Template and identity pins, against spikes/first-payment/migration/README.md.
const signers = testSigners()
const { lean, falcon, stranger } = signers
const id = agileIdentity(lean.key.publicKey, 31337n)
assert.equal(id.address, "0x4a9BB48B2D7a5Aedba006a576Ec1b77F00C463a0")
assert.equal(id.address, fixture.sender)
assert.equal(id.runtimeHash, fixture.runtimeHash)
assert.equal(id.leanPublicKey, fixture.leanKey)
assert.equal((id.runtime.length - 2) / 2, 899)
assert.equal(agileIdentity(lean.key.publicKey, 701563864n).address, id.address, "the address does not depend on the chain")
for (const [name, sig] of [
  ["setFalconKey(bytes,bytes)", P.selectors.setFalconKey],
  ["isValidSignature(bytes32,bytes)", P.selectors.isValidSignature],
  ["keyCommitment()", P.selectors.keyCommitment],
  ["leanPublicKey()", P.selectors.leanPublicKey],
])
  assert.equal(toFunctionSelector(name), sig)
assert.equal(keccak256(toHex("QryptFalconKey(uint256 chainId,address account,bytes32 previous,bytes32 next)")), P.keyTypehash)
assert.throws(() => agileIdentity("0x1234", 1n))
assert.throws(() => agileIdentity(lean.key.publicKey, 0n))
pass("template hash, 899-byte runtime, harness address and selectors")

// Offline Falcon verification against the same signer the on-chain verifier accepts.
const coeffs = falconFromSeed(hexToBytes(keccak256(toHex("qrypt-migration-falcon-test-only")))).publicKeyCoeffs
assert.equal(nttKey(coeffs), referenceNtt(coeffs))
assert.equal(nttKey(coeffs), falcon.key.key)
assert.deepEqual(coefficientKey(falcon.key.key), coeffs)
assert.equal(falconCommitment(falcon.key.key), fixture.falconCommitment)
const message = keccak256(toHex("local-only application message"))
const fsig = falcon.sign(message)
assert.equal(verifyFalcon(falcon.key.key, message, fsig), true)
assert.equal(verifyFalcon(falcon.key.key, keccak256(toHex("other")), fsig), false)
assert.equal(verifyFalcon(stranger.key.key, message, fsig), false)
for (const at of [0, 39, 40, 700, 1063]) {
  const bad = hexToBytes(fsig)
  bad[at] ^= 1
  assert.equal(verifyFalcon(falcon.key.key, message, bytesToHex(bad)), false, `mutation at ${at}`)
}
assert.equal(verifyFalcon(falcon.key.key, message, fsig.slice(0, -2) as Hex), false)
assert.equal(verifyFalcon(falcon.key.key.slice(0, -2) as Hex, message, fsig), false)
const outOfRange = hexToBytes(fsig)
outOfRange[40] = 0xff
outOfRange[41] = 0xff
assert.equal(verifyFalcon(falcon.key.key, message, bytesToHex(outOfRange)), false)
pass("Falcon NTT key matches the spike transform, round-trips, verifies and rejects mutations")

// Rebuild the harness transactions byte for byte and verify their signatures offline.
const harness = Object.fromEntries(Object.entries(fixture.steps).map(([k, v]) => [k, decodeTx(v.raw as Hex)]))
const rebuild = (state: AgileState, key: Parameters<typeof buildSpend>[2], signature: Hex) => attachSignature(buildSpend(id, state, key, pay, fee), signature).raw
assert.equal(rebuild({ kind: "undeployed", nonce: 0n }, lean.key, harness["migration-first"].signatures[0].signature), fixture.steps["migration-first"].raw)
assert.equal(rebuild({ kind: "lean", nonce: 2n }, lean.key, harness["migration-repeat"].signatures[0].signature), fixture.steps["migration-repeat"].raw)
const falconState: AgileState = { kind: "falcon", nonce: 5n, commitment: fixture.falconCommitment as Hex }
assert.equal(rebuild(falconState, falcon.key, harness["migration-new-falcon-key"].signatures[0].signature), fixture.steps["migration-new-falcon-key"].raw)
const proofOf = (data: Hex) => decodeFunctionData({ abi: parseAbi(["function setFalconKey(bytes,bytes)"]), data }).args[1]
const harnessMigrate = harness["migration-migrate"]
const harnessProof = proofOf(harnessMigrate.frames[1].data)
const atFour: AgileState = { kind: "lean", nonce: 4n }
const migrateAgain = buildKeyChange(id, atFour, lean.key, checkKeyProof(id, atFour, falcon.key.key, harnessProof), fee)
assert.equal(attachSignature(migrateAgain, harnessMigrate.signatures[0].signature).raw, fixture.steps["migration-migrate"].raw)
const harnessDamaged = proofOf(harness["migration-bad-possession"].frames[1].data)
assert.throws(() => checkKeyProof(id, { kind: "lean", nonce: 3n }, falcon.key.key, harnessDamaged), /does not verify/)
pass("harness first, repeat, migrate and Falcon payments rebuild byte for byte; the harness's bad proof is refused offline")

// State checks.
const legacy = daisugiIdentity(toHex(1, { size: 32 }))
const obs = (o: Partial<Parameters<typeof readState>[1]>) => ({ chainId: 31337n, code: "0x" as Hex, keyCommitment: ZERO, nonce: 0n, ...o })
assert.deepEqual(readState(id, obs({})), { kind: "undeployed", nonce: 0n })
assert.deepEqual(readState(id, obs({ code: id.runtime })), { kind: "lean", nonce: 0n })
assert.deepEqual(readState(id, obs({ code: id.runtime, nonce: 6n, keyCommitment: falconState.commitment })), { ...falconState, nonce: 6n })
assert.throws(() => readState(id, obs({ chainId: 1n })), /Wrong network/)
assert.throws(() => readState(id, obs({ nonce: 1n })), /Inconsistent/)
assert.throws(() => readState(id, obs({ keyCommitment: falconState.commitment })), /Inconsistent/)
assert.throws(() => readState(id, obs({ code: legacy.runtime, nonce: 3n })), /Existing wallets cannot change scheme/)
assert.throws(() => readState(id, obs({ code: agileIdentity(falcon.key.key.slice(0, 66) as Hex, 31337n).runtime })), /does not hold/)
assert.throws(() => readState(id, obs({ code: id.runtime, keyCommitment: "0x01" })))
pass("undeployed, lean, Falcon, wrong chain, inconsistent and foreign or legacy code")

// Builders and refusals.
const predeployed = buildSpend(id, { kind: "lean", nonce: 1n }, lean.key, pay, fee)
assert.equal(predeployed.tx.frames.length, 2, "no creation frame when someone else already deployed it")
const first = buildSpend(id, { kind: "undeployed", nonce: 0n }, lean.key, pay, fee)
assert.deepEqual(first.tx.frames.map((f) => f.mode), [Mode.DEFAULT, Mode.VERIFY, Mode.SENDER])
assert.match(first.review.lines.join(" "), /Creates the account/)
assert.equal(first.review.warnings.length, 0)
assert.equal(first.expected.nonce, 2n)
assert.equal(predeployed.expected.nonce, 2n)
const batch = buildSpend(id, falconState, falcon.key, { kind: "calls", calls: [{ to: recipient, value: 1n }, { to: recipient, data: "0x1234" }] }, fee)
assert.deepEqual(batch.tx.frames.map((f) => f.flags), [3, 4, 0])
assert.equal(batch.tx.frames[0].data, falcon.key.key)
assert.match(batch.review.warnings[0], /340100 verification work/)
const invalid: Spend[] = [{ ...pay, value: 0n }, { ...pay, to: id.address }, { ...pay, to: "0x0000000000000000000000000000000000000000" }]
for (const bad of invalid)
  assert.throws(() => buildSpend(id, atFour, lean.key, bad, fee))
assert.throws(() => buildSpend(id, atFour, lean.key, { kind: "calls", calls: [] }, fee))
assert.throws(() => buildSpend(id, atFour, lean.key, pay, 0n))
assert.throws(() => buildSpend(id, falconState, lean.key, pay, fee), /leanSPHINCS key is retired/)
assert.throws(() => buildSpend(id, atFour, falcon.key, pay, fee), /still uses leanSPHINCS/)
assert.throws(() => buildSpend(id, falconState, stranger.key, pay, fee), /does not match/)
assert.throws(() => buildSpend(id, atFour, { scheme: "leanSPHINCS", publicKey: toHex(7, { size: 32 }) }, pay, fee), /does not own/)
assert.throws(() => attachSignature(first, toHex(new Uint8Array(7740))), /does not verify/)
assert.throws(() => attachSignature(batch, stranger.sign(batch.digest)), /does not verify/)
pass("creation only when undeployed, batches, Falcon witness, input validation and scheme refusals")

// Key possession and key change rules.
const request = keyProofRequest(id, atFour, falcon.key.key)
assert.equal(request.previous, ZERO)
const proof = checkKeyProof(id, atFour, falcon.key.key, falcon.sign(request.digest))
assert.throws(() => keyProofRequest(id, { kind: "undeployed", nonce: 0n }, falcon.key.key), /Activate/)
assert.throws(() => keyProofRequest(id, falconState, falcon.key.key), /already active/)
assert.throws(() => checkKeyProof(id, atFour, falcon.key.key, stranger.sign(request.digest)), /does not verify/)
assert.throws(() => checkKeyProof(id, falconState, stranger.key.key, falcon.sign(request.digest)), /does not verify/, "proof from lean mode is not valid for a rotation")
const forged: KeyProof = { ...proof }
assert.throws(() => buildKeyChange(id, atFour, lean.key, forged, fee), /possession proof first/)
assert.throws(() => buildKeyChange(agileIdentity(lean.key.publicKey, 1n), atFour, lean.key, proof, fee), /another chain/)
assert.throws(() => buildKeyChange(id, falconState, falcon.key, proof, fee), /another chain, account or starting key/)
const change = buildKeyChange(id, atFour, lean.key, proof, fee)
assert.equal(change.review.irreversible, true)
assert.equal(change.review.title, "Switch to Falcon-512")
assert.deepEqual(change.expected, { kind: "falcon", nonce: 5n, commitment: falconState.commitment })
assert.deepEqual(confirmKeyChange(change, { kind: "lean", nonce: 4n }), { switched: false, reason: "Not included yet." })
assert.equal(confirmKeyChange(change, { kind: "lean", nonce: 5n }).switched, false)
assert.deepEqual(confirmKeyChange(change, change.expected), { switched: true })
assert.throws(() => confirmKeyChange(batch, falconState), /Not a key change/)
assert.equal(confirmKeyChange(change, { ...falconState, nonce: 4n }).switched, false)
const rotation = keyProofRequest(id, falconState, stranger.key.key)
assert.equal(rotation.previous, falconState.commitment)
const rotate = buildKeyChange(id, falconState, falcon.key, checkKeyProof(id, falconState, stranger.key.key, stranger.sign(rotation.digest)), fee)
assert.equal(rotate.review.title, "Rotate Falcon key")
pass("possession proofs bind chain, account and previous key; forged or unchecked proofs are refused; migration and rotation")

// ERC-1271 formats and restore.
const leanAppSig = lean.sign(message)
assert.equal(appSignature(id, atFour, lean.key, message, leanAppSig), leanAppSig)
assert.throws(() => appSignature(id, falconState, lean.key, message, leanAppSig), /retired/)
assert.equal(appSignature(id, falconState, falcon.key, message, fsig), fsig + falcon.key.key.slice(2))
assert.throws(() => appSignature(id, falconState, falcon.key, keccak256("0x01"), fsig), /does not verify/)
const migrated = obs({ code: id.runtime, nonce: 6n, keyCommitment: falconState.commitment })
const bundle = restoreRequirements(id, readState(id, migrated))
assert.deepEqual(bundle.signer, { scheme: "falcon512", commitment: falconState.commitment })
assert.deepEqual(bundle.retired, ["leanSPHINCS"])
assert.equal(checkRestore(bundle, migrated, falcon.key).id.address, id.address)
assert.throws(() => checkRestore(bundle, migrated, lean.key), /retired/)
assert.throws(() => checkRestore({ ...bundle, address: legacy.address }, migrated, falcon.key), /does not match/)
assert.throws(() => checkRestore({ ...bundle, profile: "qrypt-lean-daisugi-7740-v2" as typeof bundle.profile }, migrated, falcon.key), /different account profile/)
assert.deepEqual(restoreRequirements(id, atFour).signer, { scheme: "leanSPHINCS", publicKey: id.leanPublicKey })
pass("app signature formats flip at migration; restore needs the lean identity and the active key")

// The offline ledger agrees with the harness about the harness's own envelopes.
const ledger = new OfflineLedger(id)
assert.deepEqual(ledger.submit(fixture.steps["migration-first"].raw as Hex), { included: true, failed: [] })
assert.equal(ledger.nonce, 2n)
assert.deepEqual(ledger.submit(fixture.steps["migration-repeat"].raw as Hex), { included: true, failed: [] })
assert.equal(ledger.nonce, 3n)
assert.deepEqual(ledger.submit(fixture.steps["migration-bad-possession"].raw as Hex), { included: true, failed: ["setFalconKey reverted"] })
assert.equal(ledger.commitment, ZERO)
assert.deepEqual(ledger.submit(fixture.steps["migration-migrate"].raw as Hex), { included: true, failed: [] })
assert.equal(ledger.commitment, fixture.falconCommitment)
assert.deepEqual(ledger.submit(fixture.steps["migration-new-falcon-key"].raw as Hex), { included: true, failed: [] })
const wrongChain = decodeTx(fixture.steps["migration-repeat"].raw as Hex)
wrongChain.chainId = 31338n
assert.equal(ledger.submit(encodeTx(wrongChain)).included, false)
pass("offline ledger replays first, failed key change, migration and Falcon payment like the harness")

// The demo lifecycle.
const started = Date.now()
const report = runAgileLifecycle(signers)
const outcomes = Object.fromEntries(transcript(report).map((s) => [s.name, s.outcome]))
assert.equal(report.address, id.address)
assert.deepEqual(
  Object.fromEntries(Object.entries(outcomes).map(([k, v]) => [k, v.split(":")[0]])),
  {
    identity: `address ${id.address}, runtime ${id.runtimeHash}`.split(":")[0],
    "first-payment": "included",
    "falcon-before-migration": "refused",
    "bad-possession-proof": "refused",
    "proof-for-other-chain": "refused",
    migrate: "included",
    "confirm-migration": '{"switched"',
    "old-lean-key": "refused",
    "stale-lean-envelope": "rejected",
    "stranger-falcon-key": "refused",
    "falcon-payment": "included",
    "falcon-repeat": "included",
    "restore-with-lean-key": "refused",
    "restore-with-falcon-key": "accepted",
    "restore-without-identity": "refused",
    "existing-wallet": "refused",
  }
)
assert.equal(outcomes["confirm-migration"], '{"switched":true}')
assert.equal(outcomes["stale-lean-envelope"], "rejected: VERIFY reverted")
assert.match(outcomes["existing-wallet"], /Existing wallets cannot change scheme/)
assert.deepEqual(report.steps.at(-1)!.state, { kind: "falcon", nonce: 5n, commitment: fixture.falconCommitment })
const again = runAgileLifecycle(signers)
assert.deepEqual(transcript(again), transcript(report))
assert.equal(sigHash(decodeTx(report.steps[1].raw!)), sigHash(decodeTx(again.steps[1].raw!)))
pass(`demo lifecycle: ${report.steps.length} steps, same transcript on a second run (${Date.now() - started} ms for both)`)

console.log(`${checks} agile account checks passed`)
