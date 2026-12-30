// Offline frame-transaction decoding for the /inspect page. Pure: no RPC, no keys, no signing, no broadcasting.
import {
  decodeTx,
  encodeTx,
  Flag,
  intrinsicGasBound,
  sigHash as daisugiSigHash,
  totalFrameGas,
  type FrameTx,
} from "@qpay/frametx"
import { decodeFunctionData, getAddress, isAddressEqual, keccak256, parseAbi, size, slice, type Address, type Hex } from "viem"
import { decodeHegota, hegotaHashes, maxGas } from "../../../../packages/protocol/src/hegota"
import { daisugi, hegotaFixture } from "../../../../packages/protocol/src/profiles"
import deployment from "../../../../deployments/701563864.json"

export type Revision = "daisugi" | "hegota"

export const REVISIONS: Record<Revision, { label: string; envelope: string; summary: string }> = {
  daisugi: {
    label: "Daisugi",
    envelope: daisugi.envelope,
    summary: "8 outer fields with a separate signature list. Nethermind feature/eip8288-lean at af50ed1917.",
  },
  hegota: {
    label: "Hegotá",
    envelope: hegotaFixture.envelope,
    summary: "7 outer fields with proofs in leading PROOF frames. EIP-8141 19ca3abf with 160-bit leanSPHINCS. Devnet-1.",
  },
}

/** Upper bounds on what the page will parse. A leanSPHINCS Daisugi payment is about 8 KiB. */
export const LIMITS = { rawBytes: 64 * 1024, frames: 64, inputChars: 64 * 1024 * 2 + 4096 }

/**
 * Where a value comes from. `decoded` and `node` are observations; `derived` is computed deterministically from
 * observations; `inferred` applies EIP-8141 semantics or a heuristic and could be wrong.
 */
export type Source = "decoded" | "node" | "derived" | "inferred"

export interface CallArg {
  name: string
  value: string
}
export interface DecodedCall {
  name: string
  signature: string
  args: CallArg[]
  raw: { name: string; args: readonly unknown[] }
}

export interface ProofClaim {
  key: Hex
  message: Hex
  /** A zero message on the wire resolves to the transaction's signing hash. */
  messageIsSigHash: boolean
  proofBytes: number
  proofDigest: Hex
}

export interface InspectedFrame {
  index: number
  mode: number
  modeName: string
  flags: number
  approvesPayment: boolean
  approvesExecution: boolean
  atomic: boolean
  unknownFlags: number
  /** As encoded. `null` means the frame targets the transaction sender. */
  target: Address | null
  resolvedTarget: Address
  executionGas: bigint
  stateGas: bigint
  value: bigint
  data: Hex
  dataBytes: number
  call?: DecodedCall
  proof?: ProofClaim
}

export interface InspectedSignature {
  scheme: number
  schemeName: string
  signer: Address | null
  msg: Hex | null
  bytes: number
}

export interface HashRow {
  label: string
  value: Hex
  source: Source
  note: string
}

export interface Finding {
  title: string
  detail: string
  source: Source
  tone: "neutral" | "good" | "warn" | "bad"
}

export interface Inspected {
  revision: Revision
  rawBytes: number
  chainId: bigint
  nonce: bigint
  nonceKeys: bigint[]
  sender: Address
  frames: InspectedFrame[]
  signatures: InspectedSignature[]
  blobs: Hex[]
  maxFee: bigint
  priorityFee: bigint
  declaredGas: bigint
  /** Qrypt's builder bound for Daisugi intrinsic gas. */
  intrinsicBound?: bigint
  /** EIP-8141's `max_gas`. Hegotá only: its rules fix the value, where Daisugi has a bound. */
  gasLimit?: bigint
  hashes: HashRow[]
  /** Frame indexes grouped by EIP-8141 atomic batch. */
  batches: number[][]
  payerFrame?: number
  executionFrame?: number
  findings: Finding[]
}

export class InputError extends Error {}

const MODE_NAMES: Record<Revision, string[]> = {
  daisugi: ["DEFAULT", "VERIFY", "SENDER"],
  hegota: ["DEFAULT", "VERIFY", "SENDER", "PROOF"],
}
const SCHEMES = ["ARBITRARY", "SECP256K1", "P256"]

const lower = (a: string) => a.toLowerCase()
const KNOWN: Record<string, { label: string; decimals?: number; symbol?: string }> = {
  [lower(deployment.usdc)]: { label: "USDC", decimals: 6, symbol: "USDC" },
  [lower(deployment.sponsor)]: { label: "Qrypt sponsor EOA" },
  [lower(deployment.uniswap.permit2)]: { label: "Permit2" },
  [lower(deployment.uniswap.universalRouter)]: { label: "Uniswap Universal Router" },
  [lower(deployment.verifier)]: { label: "Falcon-512 verifier" },
  "0x00000000000000000000000000000000000081a1": { label: "secp256k1 verifier" },
  "0x00000000000000000000000000000000000081a3": { label: "leanSPHINCS verifier" },
}
for (const t of deployment.tokens) KNOWN[lower(t.address)] = { label: t.symbol, decimals: t.decimals, symbol: t.symbol }

export const addressLabel = (a: Address | null | undefined) => (a ? KNOWN[lower(a)]?.label : undefined)

/** Normalises pasted hex: strips whitespace, adds a missing 0x, and enforces the size limit before any parsing. */
export function parseRaw(input: string): Hex {
  if (input.length > LIMITS.inputChars) throw new InputError(`Input is over ${LIMITS.rawBytes / 1024} KiB. Nothing was parsed.`)
  let hex = input.replace(/\s+/g, "")
  if (!hex) throw new InputError("Paste a raw transaction as hex.")
  if (!/^0x/i.test(hex)) hex = "0x" + hex
  if (!/^0x[0-9a-fA-F]*$/.test(hex)) throw new InputError("Input contains characters that are not hex.")
  if (hex.length % 2) throw new InputError("Hex has an odd number of digits, so it is not whole bytes.")
  const bytes = (hex.length - 2) / 2
  if (bytes > LIMITS.rawBytes) throw new InputError(`Transaction is ${bytes.toLocaleString()} bytes. The limit is ${LIMITS.rawBytes.toLocaleString()}.`)
  if (bytes < 2) throw new InputError("Input is too short to be a transaction.")
  const type = hex.slice(0, 4).toLowerCase()
  if (type !== "0x06") throw new InputError(`Type byte is ${type}, not 0x06. Only EIP-8141 frame transactions are supported.`)
  return hex.toLowerCase() as Hex
}

export const isTxHash = (s: string): s is Hex => /^0x[0-9a-fA-F]{64}$/.test(s)

const ABI = parseAbi([
  "function setFalconKey(bytes nttKey, bytes possessionProof)",
  "function transfer(address to, uint256 amount)",
  "function approve(address spender, uint256 amount)",
  "function transferFrom(address from, address to, uint256 amount)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
  "function execute(bytes commands, bytes[] inputs, uint256 deadline)",
])

function formatArg(type: string, value: unknown, token?: { decimals?: number; symbol?: string }): string {
  if (typeof value === "bigint") {
    if (token?.decimals !== undefined && type.startsWith("uint") && type !== "uint48") {
      const whole = value / 10n ** BigInt(token.decimals)
      const frac = (value % 10n ** BigInt(token.decimals)).toString().padStart(token.decimals, "0").replace(/0+$/, "")
      return `${value.toString()} (${whole.toLocaleString()}${frac ? "." + frac : ""} ${token.symbol})`
    }
    return value.toString()
  }
  if (typeof value === "string" && type === "address") {
    const label = addressLabel(value as Address)
    return label ? `${getAddress(value)} (${label})` : getAddress(value)
  }
  if (Array.isArray(value)) return `[${value.length} item${value.length === 1 ? "" : "s"}]`
  if (typeof value === "string" && value.startsWith("0x")) return size(value as Hex) > 32 ? `${size(value as Hex)} bytes` : value
  return String(value)
}

function decodeCall(target: Address, data: Hex): DecodedCall | undefined {
  if (size(data) < 4) return undefined
  try {
    const decoded = decodeFunctionData({ abi: ABI, data })
    const item = ABI.find(
      (f) => f.name === decoded.functionName && f.inputs.length === (decoded.args?.length ?? 0),
    )
    if (!item) return undefined
    const token = KNOWN[lower(target)]
    const args = (decoded.args ?? []) as readonly unknown[]
    return {
      name: item.name,
      signature: `${item.name}(${item.inputs.map((i) => i.type).join(",")})`,
      args: item.inputs.map((input, i) => ({ name: input.name ?? `arg${i}`, value: formatArg(input.type, args[i], token) })),
      raw: { name: item.name, args },
    }
  } catch {
    return undefined
  }
}

/** EIP-8141: a frame with ATOMIC_BATCH joins the following frame; a run of flagged frames closes at the first unflagged one. */
function atomicBatches(frames: { atomic: boolean }[]): { batches: number[][]; dangling: boolean } {
  const batches: number[][] = []
  let open: number[] = []
  frames.forEach((f, i) => {
    if (f.atomic) open.push(i)
    else if (open.length) {
      batches.push([...open, i])
      open = []
    }
  })
  return { batches, dangling: open.length > 0 }
}

interface RawFrame {
  mode: number
  flags: number
  target: Address | null
  execution: bigint
  state: bigint
  value: bigint
  data: Hex
}

function frames(revision: Revision, sender: Address, raw: RawFrame[], claims: ProofClaim[]): InspectedFrame[] {
  let claim = 0
  return raw.map((f, index) => {
    const resolvedTarget = f.target ? getAddress(f.target) : sender
    const proof = revision === "hegota" && f.mode === 3 ? claims[claim++] : undefined
    return {
      index,
      mode: f.mode,
      modeName: MODE_NAMES[revision][f.mode] ?? `UNKNOWN(${f.mode})`,
      flags: f.flags,
      approvesPayment: (f.flags & Flag.PAYMENT) !== 0,
      approvesExecution: (f.flags & Flag.EXECUTION) !== 0,
      atomic: (f.flags & Flag.ATOMIC_BATCH) !== 0,
      unknownFlags: f.flags & ~0x7,
      target: f.target ? getAddress(f.target) : null,
      resolvedTarget,
      executionGas: f.execution,
      stateGas: f.state,
      value: f.value,
      data: f.data,
      dataBytes: size(f.data),
      call: proof ? undefined : decodeCall(resolvedTarget, f.data),
      proof,
    }
  })
}

/** Findings that follow from the envelope alone. Receipt-backed findings are added by the lookup. */
function staticFindings(tx: Omit<Inspected, "findings">, dangling: boolean): Finding[] {
  const out: Finding[] = []
  const verify = tx.frames.filter((f) => f.mode === 1)
  const payer = tx.payerFrame === undefined ? undefined : tx.frames[tx.payerFrame]
  const sponsored = payer && !isAddressEqual(payer.resolvedTarget, tx.sender)
  if (payer)
    out.push({
      title: sponsored ? "Sponsored: another account expected to pay" : "Sender expected to pay",
      detail: `Frame ${payer.index} is the first VERIFY frame that approves payment, so its target ${payer.resolvedTarget}${addressLabel(payer.resolvedTarget) ? ` (${addressLabel(payer.resolvedTarget)})` : ""} becomes the payer if it succeeds.`,
      source: "inferred",
      tone: "neutral",
    })
  else if (tx.revision === "daisugi" || verify.length)
    out.push({
      title: "No VERIFY frame approves payment",
      detail: "Without a payment approval no account pays for this transaction, so a node should refuse it.",
      source: "inferred",
      tone: "warn",
    })
  if (sponsored && tx.revision === "hegota")
    out.push({
      title: "Not for the public mempool",
      detail: "Nodes pass on only frame transactions whose sender approves execution and payment in one frame. A block can still include this one, if a node takes it privately.",
      source: "inferred",
      tone: "warn",
    })
  if (tx.executionFrame === undefined && verify.length)
    out.push({
      title: "No VERIFY frame approves execution",
      detail: "SENDER frames run only after the sender approves execution.",
      source: "inferred",
      tone: "warn",
    })
  for (const batch of tx.batches)
    out.push({
      title: `Atomic batch: frames ${batch.join(", ")}`,
      detail: "If any frame in this batch reverts, the state changes of every frame in it revert together. Fees are still charged.",
      source: "inferred",
      tone: "neutral",
    })
  if (dangling)
    out.push({
      title: "Last frame sets ATOMIC_BATCH",
      detail: "The flag joins a frame with the next one, but no frame follows, so EIP-8141 makes the transaction invalid.",
      source: "inferred",
      tone: "bad",
    })
  for (const f of tx.frames.filter((f) => f.unknownFlags))
    out.push({
      title: `Frame ${f.index} sets unknown flag bits`,
      detail: `Bits 0x${f.unknownFlags.toString(16)} have no meaning in this revision.`,
      source: "decoded",
      tone: "warn",
    })
  for (const f of tx.frames.filter((f) => f.call?.raw.name === "execute")) {
    const deadline = f.call!.raw.args[2]
    if (typeof deadline === "bigint")
      out.push({
        title: `Frame ${f.index} has a router deadline`,
        detail: `Universal Router reverts with TransactionDeadlinePassed if the block timestamp exceeds ${deadline} (${new Date(Number(deadline) * 1000).toISOString()}).`,
        source: "decoded",
        tone: "neutral",
      })
  }
  return out
}

function finish(base: Omit<Inspected, "findings" | "batches" | "payerFrame" | "executionFrame">): Inspected {
  if (base.frames.length > LIMITS.frames) throw new InputError(`${base.frames.length} frames is over the ${LIMITS.frames}-frame limit.`)
  const { batches, dangling } = atomicBatches(base.frames)
  const verify = base.frames.filter((f) => f.mode === 1)
  const tx = {
    ...base,
    batches,
    payerFrame: verify.find((f) => f.approvesPayment)?.index,
    executionFrame: verify.find((f) => f.approvesExecution)?.index,
  }
  return { ...tx, findings: staticFindings(tx, dangling) }
}

export function fromDaisugi(tx: FrameTx, raw: Hex): Inspected {
  const canonical = encodeTx(tx) === raw
  const hashes: HashRow[] = [
    { label: "Transaction hash", value: keccak256(raw), source: "derived", note: "keccak256 of the raw bytes" },
    {
      label: "Signature hash",
      value: daisugiSigHash(tx),
      source: "derived",
      note: "keccak256 of the envelope with each canonical-hash signature replaced by its length",
    },
  ]
  const inspected = finish({
    revision: "daisugi",
    rawBytes: size(raw),
    chainId: tx.chainId,
    nonce: tx.nonce,
    nonceKeys: tx.nonceKeys,
    sender: tx.sender,
    frames: frames(
      "daisugi",
      tx.sender,
      tx.frames.map((f) => ({ ...f, execution: f.limits.execution, state: f.limits.state })),
      [],
    ),
    signatures: tx.signatures.map((s) => ({
      scheme: s.scheme,
      schemeName: SCHEMES[s.scheme] ?? `UNKNOWN(${s.scheme})`,
      signer: s.signer,
      msg: s.msg,
      bytes: size(s.signature),
    })),
    blobs: [],
    maxFee: tx.fees.maxFee,
    priorityFee: tx.fees.maxPriorityFeePerGas,
    declaredGas: totalFrameGas(tx.frames),
    intrinsicBound: intrinsicGasBound(tx),
    hashes,
  })
  if (!canonical)
    inspected.findings.unshift({
      title: "Non-canonical encoding",
      detail: "Re-encoding the decoded fields gives different bytes. The hash above is over the input as given.",
      source: "derived",
      tone: "warn",
    })
  if (tx.chainId !== daisugi.chainId)
    inspected.findings.unshift({
      title: `Chain ID ${tx.chainId} is not Daisugi`,
      detail: `Daisugi devnet uses chain ID ${daisugi.chainId}. The envelope still decodes.`,
      source: "decoded",
      tone: "warn",
    })
  return inspected
}

export function decodeDaisugi(raw: Hex): Inspected {
  return fromDaisugi(decodeTx(raw), raw)
}

export function decodeHegotaTx(raw: Hex): Inspected {
  const tx = decodeHegota(raw)
  const h = hegotaHashes(tx)
  const claims: ProofClaim[] = h.claims.map((c) => ({
    key: c.key,
    message: c.message,
    messageIsSigHash: c.messageIsSigHash,
    proofBytes: size(c.proof),
    proofDigest: keccak256(c.proof),
  }))
  const sender = getAddress(tx.sender)
  const inspected = finish({
    revision: "hegota",
    rawBytes: size(raw),
    chainId: tx.chainId,
    nonce: tx.nonce,
    nonceKeys: [],
    sender,
    frames: frames("hegota", sender, tx.frames, claims),
    signatures: [],
    blobs: tx.blobs,
    maxFee: tx.maxFee,
    priorityFee: tx.priorityFee,
    declaredGas: tx.frames.reduce((n, f) => n + f.execution + f.state, 0n),
    gasLimit: maxGas(tx),
    hashes: [
      { label: "Transaction hash", value: h.txHash, source: "derived", note: "The first 32 bytes of the signature hash. Proofs of the same length share it. JSON-RPC uses it" },
      { label: "Signature hash (40 bytes)", value: h.sigHash40, source: "derived", note: "shake256(0x06 || rlp(tx), 40), with each proof replaced by its length in 4 bytes and flag 0x40 set on its frame. secp256k1 signs the first 32 bytes" },
      { label: "Payload hash", value: h.fullHash, source: "derived", note: "keccak256 of the raw bytes, proofs included. Peers use it, JSON-RPC does not" },
    ],
  })
  for (const f of inspected.frames.filter((f) => f.proof)) {
    const p = f.proof!
    inspected.findings.push({
      title: `Frame ${f.index} carries a proof claim`,
      detail: `${p.proofBytes.toLocaleString()} proof bytes for key ${slice(p.key, 0, 8)}…, over ${p.messageIsSigHash ? "the transaction signing hash" : "an explicit message"}. Proof validity is not checked here.`,
      source: "derived",
      tone: "neutral",
    })
  }
  return inspected
}

export function decodeAs(revision: Revision, raw: Hex): Inspected {
  return revision === "daisugi" ? decodeDaisugi(raw) : decodeHegotaTx(raw)
}

/** Which revisions accept these bytes, so a failed decode can point at the other one without switching silently. */
export function alsoDecodesAs(revision: Revision, raw: Hex): Revision | undefined {
  const other: Revision = revision === "daisugi" ? "hegota" : "daisugi"
  try {
    decodeAs(other, raw)
    return other
  } catch {
    return undefined
  }
}

export const describeError = (e: unknown) => (e instanceof Error ? e.message : "Could not decode this input.")
