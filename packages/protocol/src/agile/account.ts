// Agile account: starts on leanSPHINCS, switches once (or rotates later) to Falcon-512 at the same address.
// Offline only: no RPC, no key storage, no signing, no broadcast. The caller reads chain state and holds keys.
import { concat, encodeAbiParameters, encodeFunctionData, getAddress, hexToBytes, isHex, keccak256, parseAbi, size, type Address, type Hex } from "viem"
import { create2Address, create2Frame, encodeTx, Flag, frame, Mode, Scheme, sigHash, withMaxFee, type Frame, type FrameTx } from "@qpay/frametx"
import { verify as verifyLean } from "../../../lean/leansphincs"
import { falconCommitment, verifyFalcon } from "./falcon"
import { agileProfile as P, runtimePrefix, template, ZERO } from "./profile"

export type SchemeName = "leanSPHINCS" | "falcon512"

export interface AgileIdentity {
  profile: typeof P.id
  chainId: bigint
  /** PK.seed || PK.root. Fixed forever: it is in the code and the CREATE2 salt, even after migration. */
  leanPublicKey: Hex
  salt: Hex
  init: Hex
  address: Address
  runtime: Hex
  runtimeHash: Hex
}

export function agileIdentity(leanPublicKey: Hex, chainId: bigint): AgileIdentity {
  if (!isHex(leanPublicKey) || size(leanPublicKey) !== 32) throw Error("Expected a 32-byte leanSPHINCS public key.")
  if (chainId <= 0n) throw Error("Expected a chain ID.")
  const key = leanPublicKey.toLowerCase() as Hex
  const init = concat([template, key])
  const salt = keccak256(key)
  const runtime = concat([runtimePrefix, key])
  return { profile: P.id, chainId, leanPublicKey: key, salt, init, address: create2Address(salt, init), runtime, runtimeHash: keccak256(runtime) }
}

/** What the wallet read from the chain: `eth_getCode`, `keyCommitment()` (slot 0) and the account nonce. */
export interface ChainObservation {
  chainId: bigint
  code: Hex
  keyCommitment: Hex
  nonce: bigint
}

export type AgileState =
  | { kind: "undeployed"; nonce: 0n }
  | { kind: "lean"; nonce: bigint }
  | { kind: "falcon"; nonce: bigint; commitment: Hex }

export const activeScheme = (s: AgileState): SchemeName => (s.kind === "falcon" ? "falcon512" : "leanSPHINCS")

/**
 * Classifies the observed account. Throws on anything that is not this template at this address, including every
 * already deployed Qrypt wallet: those keep their scheme and this module never builds for them.
 */
export function readState(id: AgileIdentity, o: ChainObservation): AgileState {
  if (o.chainId !== id.chainId) throw Error("Wrong network. Signing disabled.")
  const commitment = o.keyCommitment.toLowerCase() as Hex
  if (!isHex(commitment) || size(commitment) !== 32) throw Error("Expected a 32-byte key commitment.")
  if (o.code === "0x") {
    if (o.nonce !== 0n || commitment !== ZERO) throw Error("Inconsistent state: no code, but a nonce or key commitment.")
    return { kind: "undeployed", nonce: 0n }
  }
  if (keccak256(o.code) !== id.runtimeHash)
    throw Error("This address does not hold the agile account template. Existing wallets cannot change scheme.")
  return commitment === ZERO ? { kind: "lean", nonce: o.nonce } : { kind: "falcon", nonce: o.nonce, commitment }
}

/** The public half of the key the wallet will sign with. Falcon keys are NTT-domain (`nttKey(signer.publicKeyCoeffs)`). */
export type LeanKey = { scheme: "leanSPHINCS"; publicKey: Hex }
export type FalconKey = { scheme: "falcon512"; key: Hex }
export type ActiveKey = LeanKey | FalconKey

/** Refuses a key that the account's current state does not accept. Returns the VERIFY witness for Falcon. */
export function requireActiveKey(id: AgileIdentity, state: AgileState, key: ActiveKey): Hex | null {
  if (key.scheme === "leanSPHINCS") {
    if (state.kind === "falcon")
      throw Error("This account moved to Falcon-512. Its leanSPHINCS key is retired and cannot authorize anything.")
    if (key.publicKey.toLowerCase() !== id.leanPublicKey) throw Error("This leanSPHINCS key does not own the account.")
    return null
  }
  if (state.kind !== "falcon") throw Error("This account still uses leanSPHINCS. A Falcon key signs only after a migration is included.")
  const witness = key.key.toLowerCase() as Hex
  if (falconCommitment(witness) !== state.commitment) throw Error("This Falcon key does not match the account's key commitment.")
  return witness
}

export interface AgileCall {
  to: Address
  value?: bigint
  data?: Hex
  execution?: bigint
}
export type Spend = { kind: "send"; to: Address; value: bigint } | { kind: "calls"; calls: AgileCall[] }

export interface Review {
  title: string
  account: Address
  chainId: bigint
  nonce: bigint
  signer: SchemeName
  maxFee: bigint
  lines: string[]
  warnings: string[]
  irreversible: boolean
}

export interface PreparedTx {
  kind: "spend" | "key-change"
  /** Unsigned. The signature entry holds zero bytes of the right length. */
  tx: FrameTx
  digest: Hex
  key: ActiveKey
  review: Review
  /** The state once this transaction is included and every frame succeeds. Confirm against a fresh read. */
  expected: AgileState
}

const verifyFrame = (witness: Hex | null) =>
  witness
    ? frame(Mode.VERIFY, { target: null, flags: Flag.EXECUTION_AND_PAYMENT, data: witness, execution: P.gas.falconVerify })
    : frame(Mode.VERIFY, { target: null, flags: Flag.EXECUTION_AND_PAYMENT, execution: P.gas.leanVerify })

function assemble(id: AgileIdentity, state: AgileState, key: ActiveKey, witness: Hex | null, actions: Frame[], maxFeePerGas: bigint) {
  if (maxFeePerGas <= 0n) throw Error("Expected a positive max fee per gas.")
  const create = { ...create2Frame(id.salt, id.init, P.gas.create), mode: Mode.DEFAULT }
  const bytes = key.scheme === "falcon512" ? P.falconSignatureBytes : P.leanSignatureBytes
  const tx = withMaxFee(
    {
      chainId: id.chainId,
      sender: id.address,
      nonceKeys: [],
      nonce: state.nonce,
      fees: { maxFee: 0n, maxPriorityFeePerGas: P.maxPriorityFeePerGas },
      signatures: [{ scheme: Scheme.ARBITRARY, signer: null, msg: null, signature: `0x${"00".repeat(bytes)}` }],
      frames: [...(state.kind === "undeployed" ? [create] : []), verifyFrame(witness), ...actions],
    },
    maxFeePerGas
  )
  return { tx, digest: sigHash(tx) }
}

function common(id: AgileIdentity, state: AgileState, key: ActiveKey, tx: FrameTx) {
  const lines = [`Signed with ${key.scheme === "falcon512" ? "Falcon-512" : "leanSPHINCS"} at nonce ${state.nonce}.`]
  const warnings: string[] = []
  if (state.kind === "undeployed") lines.unshift(`Creates the account at ${id.address} through the CREATE2 deployer.`)
  if (key.scheme === "falcon512")
    warnings.push(`Declares ${P.gas.falconVerify + 100n} verification work. Nodes on the ${P.defaultWorkLimit} default refuse it.`)
  return { account: id.address, chainId: id.chainId, nonce: state.nonce, signer: key.scheme, maxFee: tx.fees.maxFee, lines, warnings }
}

const next = (s: AgileState): AgileState => (s.kind === "falcon" ? { ...s, nonce: s.nonce + 1n } : { kind: "lean", nonce: s.kind === "undeployed" ? 2n : s.nonce + 1n })

export function buildSpend(id: AgileIdentity, state: AgileState, key: ActiveKey, spend: Spend, maxFeePerGas: bigint): PreparedTx {
  const witness = requireActiveKey(id, state, key)
  const calls = spend.kind === "send" ? [{ to: spend.to, value: spend.value }] : spend.calls
  if (!calls.length) throw Error("Nothing to send.")
  for (const c of calls) {
    if (BigInt(c.to) === 0n || getAddress(c.to) === id.address) throw Error("Calls must target a different, nonzero address.")
    if ((c.value ?? 0n) < 0n) throw Error("Values cannot be negative.")
  }
  if (spend.kind === "send" && spend.value <= 0n) throw Error("Enter a positive amount.")
  const actions = calls.map((c, i) =>
    frame(Mode.SENDER, {
      target: c.to,
      value: c.value ?? 0n,
      data: c.data ?? "0x",
      execution: c.execution ?? P.gas.transfer,
      flags: i < calls.length - 1 ? Flag.ATOMIC_BATCH : 0,
    })
  )
  const { tx, digest } = assemble(id, state, key, witness, actions, maxFeePerGas)
  const base = common(id, state, key, tx)
  const lines =
    spend.kind === "send"
      ? [`Send ${spend.value} wei to ${getAddress(spend.to)}.`]
      : calls.map((c) => `Call ${getAddress(c.to)} with ${c.value ?? 0n} wei and ${size(c.data ?? "0x")} bytes of data.`)
  if (calls.length > 1) lines.push("The calls run as one atomic batch.")
  return {
    tx,
    digest,
    key,
    kind: "spend",
    expected: next(state),
    review: { ...base, title: spend.kind === "send" ? "Send" : "Contract calls", lines: [...lines, ...base.lines], irreversible: false },
  }
}

/** The digest the incoming Falcon key signs to prove possession for this chain, account and transition. */
export function keyProofDigest(chainId: bigint, account: Address, previous: Hex, nextCommitment: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }],
      [P.keyTypehash, chainId, account, previous, nextCommitment]
    )
  )
}

export interface KeyProof {
  chainId: bigint
  account: Address
  previous: Hex
  next: Hex
  key: Hex
  signature: Hex
}
const verifiedProofs = new WeakSet<KeyProof>()

/** The commitment a key change must start from: zero in lean mode, the current Falcon commitment afterwards. */
export function currentCommitment(state: AgileState) {
  if (state.kind === "undeployed") throw Error("Activate the account with a first payment before changing its key.")
  return state.kind === "falcon" ? state.commitment : ZERO
}

/** The digest the incoming key must sign for a change from `state`. Hand it to the new key's signer. */
export function keyProofRequest(id: AgileIdentity, state: AgileState, incoming: Hex) {
  const key = incoming.toLowerCase() as Hex
  const previous = currentCommitment(state)
  const nextCommitment = falconCommitment(key)
  if (nextCommitment === previous) throw Error("The incoming Falcon key is already active.")
  return { key, previous, next: nextCommitment, digest: keyProofDigest(id.chainId, id.address, previous, nextCommitment) }
}

/**
 * Verifies offline that the incoming key signed this exact transition. The contract checks the same proof only after
 * the fee and nonce are spent, so a wallet must never build a key change from an unchecked proof.
 */
export function checkKeyProof(id: AgileIdentity, state: AgileState, incoming: Hex, signature: Hex): Readonly<KeyProof> {
  const request = keyProofRequest(id, state, incoming)
  if (!verifyFalcon(request.key, request.digest, signature)) throw Error("The incoming Falcon key's possession proof does not verify.")
  const proof: KeyProof = { chainId: id.chainId, account: id.address, previous: request.previous, next: request.next, key: request.key, signature }
  verifiedProofs.add(proof)
  return Object.freeze(proof)
}

const accountAbi = parseAbi(["function setFalconKey(bytes,bytes)", "function isValidSignature(bytes32,bytes) returns (bytes4)"])

/** Migration (lean to Falcon) or rotation (Falcon to Falcon), signed by the key that is active now. */
export function buildKeyChange(id: AgileIdentity, state: AgileState, key: ActiveKey, proof: Readonly<KeyProof>, maxFeePerGas: bigint): PreparedTx {
  if (!verifiedProofs.has(proof as KeyProof)) throw Error("Check the incoming key's possession proof first.")
  const previous = currentCommitment(state)
  if (proof.chainId !== id.chainId || proof.account !== id.address || proof.previous !== previous)
    throw Error("This possession proof is for another chain, account or starting key.")
  const witness = requireActiveKey(id, state, key)
  const data = encodeFunctionData({ abi: accountAbi, functionName: "setFalconKey", args: [proof.key, proof.signature] })
  const { tx, digest } = assemble(id, state, key, witness, [frame(Mode.SENDER, { target: id.address, execution: P.gas.management, data })], maxFeePerGas)
  const base = common(id, state, key, tx)
  const migrating = state.kind === "lean"
  const lines = migrating
    ? [
        `Switch ${id.address} from leanSPHINCS to Falcon-512. The address and code stay the same.`,
        "Once included, the leanSPHINCS key can never authorize this account again, and app signatures change format.",
      ]
    : ["Replace the active Falcon-512 key. The current Falcon key stops working once this is included."]
  lines.push(`New key commitment ${proof.next}, possession checked offline for chain ${id.chainId}.`)
  return {
    tx,
    digest,
    key,
    kind: "key-change",
    expected: { kind: "falcon", nonce: state.nonce + 1n, commitment: proof.next },
    review: {
      ...base,
      title: migrating ? "Switch to Falcon-512" : "Rotate Falcon key",
      lines: [...lines, ...base.lines],
      warnings: [
        ...base.warnings,
        ...(migrating ? [`Falcon-mode payments declare ${P.gas.falconVerify + 100n} work. Confirm the target network admits that before switching.`] : []),
        "If the key change frame fails, the fee and nonce are still spent and the old key stays active.",
        "There is no way back and no recovery. Back up the new Falcon key before signing.",
      ],
      irreversible: true,
    },
  }
}

/** Checks the signature offline against the key the transaction was prepared for, then fills it in. */
export function attachSignature(prepared: PreparedTx, signature: Hex): { tx: FrameTx; raw: Hex } {
  const { key, digest } = prepared
  const ok =
    key.scheme === "leanSPHINCS"
      ? size(signature) === P.leanSignatureBytes && verifyLean(hexToBytes(key.publicKey), hexToBytes(digest), hexToBytes(signature)) === true
      : verifyFalcon(key.key, digest, signature)
  if (!ok) throw Error(`The ${key.scheme} signature does not verify for this transaction.`)
  const tx = structuredClone(prepared.tx)
  tx.signatures[0].signature = signature.toLowerCase() as Hex
  if (sigHash(tx) !== digest) throw Error("Signing changed the transaction.")
  return { tx, raw: encodeTx(tx) }
}

/** The `bytes signature` argument for ERC-1271 in the current mode. Raw digests: not ready for external app requests. */
export function appSignature(id: AgileIdentity, state: AgileState, key: ActiveKey, digest: Hex, signature: Hex): Hex {
  const witness = requireActiveKey(id, state, key)
  if (key.scheme === "falcon512" && witness) {
    if (!verifyFalcon(witness, digest, signature)) throw Error("The Falcon app signature does not verify.")
    return concat([signature, witness])
  }
  if (size(signature) !== P.leanSignatureBytes || verifyLean(hexToBytes(id.leanPublicKey), hexToBytes(digest), hexToBytes(signature)) !== true)
    throw Error("The leanSPHINCS app signature does not verify.")
  return signature
}

export const isValidSignatureCall = (digest: Hex, signature: Hex) =>
  encodeFunctionData({ abi: accountAbi, functionName: "isValidSignature", args: [digest, signature] })

export const keyCommitmentCall: Hex = P.selectors.keyCommitment

/** What a backup must hold to restore this account, given its current state. */
export function restoreRequirements(id: AgileIdentity, state: AgileState) {
  return {
    profile: id.profile,
    chainId: id.chainId,
    address: id.address,
    leanPublicKey: id.leanPublicKey,
    templateHash: P.templateHash,
    signer:
      state.kind === "falcon"
        ? { scheme: "falcon512" as const, commitment: state.commitment }
        : { scheme: "leanSPHINCS" as const, publicKey: id.leanPublicKey },
    retired: state.kind === "falcon" ? (["leanSPHINCS"] as SchemeName[]) : [],
  }
}
export type RestoreBundle = Pick<ReturnType<typeof restoreRequirements>, "profile" | "chainId" | "address" | "leanPublicKey">

/**
 * Restores from a backup. The lean public key is required even after migration: it is the only way to rederive the
 * address and code. The key that the backup offers must be the one the chain says is active now.
 */
export function checkRestore(bundle: RestoreBundle, observation: ChainObservation, key: ActiveKey) {
  if (bundle.profile !== P.id) throw Error("This backup is for a different account profile.")
  const id = agileIdentity(bundle.leanPublicKey, bundle.chainId)
  if (id.address !== getAddress(bundle.address)) throw Error("The backup's address does not match its lean public key.")
  const state = readState(id, observation)
  requireActiveKey(id, state, key)
  return { id, state }
}

/** After a key change, decides from a fresh read whether it took effect. Keep every backup until `switched`. */
export function confirmKeyChange(prepared: PreparedTx, after: AgileState) {
  const want = prepared.expected
  if (prepared.kind !== "key-change" || want.kind !== "falcon") throw Error("Not a key change.")
  if (after.nonce >= want.nonce && after.kind === "falcon" && after.commitment === want.commitment) return { switched: true as const }
  if (after.nonce >= want.nonce) return { switched: false as const, reason: "Nonce advanced without the requested key. Check the receipt and current key before retrying." }
  return { switched: false as const, reason: "Not included yet." }
}
